import '../party/party-workspace.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import { useAddressKeyword, WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useCommercialNameDirectory } from '../party/RefLink';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useRefdataNames } from '../use-refdata-names';
import { listPricingEvaluations, type PricingEvaluationRecord } from './api';
import { evaluationConditions, evaluationSideWords, hasWaybill, isShipment, subjectWord, weightText, type EvaluationSide } from './evaluation-records';
import { evaluationMoney, EvaluationSheet, evaluationSideWord, type EvaluationNames } from './EvaluationSheet';
import { evaluationIssueText } from './presentation';
import { useCardSuppliers } from './use-card-suppliers';
import { useChargeCodeCatalogue } from './use-charge-code-catalogue';

const info = moduleInfoById['pricing-evaluation'];
const loadOpen = () => listPricingEvaluations({ filters: { open: ['true'] }, pageSize: 20 });
const noNumber = { cancelled: false, note: '' };

function columnsOf(names: EvaluationNames): WorkbenchColumn<PricingEvaluationRecord>[] {
  return [
    {
      key: 'recorded-at',
      header: '计费时间',
      render: (row) => (
        <time dateTime={row.recordedAt} title={formatInstant(row.recordedAt)} className="whitespace-nowrap">
          {formatInstant(row.recordedAt, { precision: 'minute' })}
        </time>
      ),
    },
    {
      key: 'subject',
      header: '货',
      render: ({ facts, evaluationId }) => {
        if (!facts) return <span className="break-all font-mono">{evaluationId}</span>;
        const cell = names.parcel(facts);
        return (
          <div className="min-w-44" title={cell.note || undefined}>
            <div className="break-all font-medium text-idpxyz-textBright">{cell.documentNumber ?? facts.subject?.id ?? '—'}</div>
            <div className="break-all text-idpxyz-breadcrumb">
              {isShipment(facts) ? '整票一起算' : cell.documentNumber ? facts.subject?.id : facts.subject && !hasWaybill(facts) ? subjectWord(facts.subject.kind) : ''}
              {cell.cancelled ? '　已取消' : ''}
            </div>
          </div>
        );
      },
    },
    { key: 'weight', header: '重量', hideWhenDetailOpen: true, render: ({ facts }) => <span className="whitespace-nowrap">{facts ? weightText(facts) : ''}</span> },
    {
      key: 'plan',
      header: '按哪张价卡',
      render: ({ facts }) =>
        facts ? (
          <div className="min-w-40">
            <div>
              {evaluationSideWord(facts.direction)}
              {facts.direction === 'BUY' && names.suppliers(facts.plan.id) ? <span className="text-idpxyz-breadcrumb">　{names.suppliers(facts.plan.id)}</span> : null}
            </div>
            <div className="break-all text-idpxyz-breadcrumb">
              {facts.plan.id} {facts.plan.version}
            </div>
          </div>
        ) : (
          <span className="text-idpxyz-breadcrumb">内容读不出</span>
        ),
    },
    {
      key: 'total',
      header: '收多少',
      right: true,
      render: ({ facts, status, laterCompletion }) =>
        facts?.total ? (
          <span className="whitespace-nowrap font-medium tabular-nums text-idpxyz-textBright">{evaluationMoney(facts.total)}</span>
        ) : (
          <div className="ml-auto flex max-w-80 flex-col items-end gap-0.5">
            <StatusPill code={status} scope="pricing-evaluation" />
            {laterCompletion ? <span className="text-idpxyz-breadcrumb">后来算成了</span> : facts?.issues[0] ? <span className="text-right">{evaluationIssueText(facts.issues[0])}</span> : null}
          </div>
        ),
    },
  ];
}

/**
 * 计费记录：系统每次按价卡算价留下的一笔。客户问这票为什么收这么多、对账单对不上时，拿运单号来这里，看照什么算的、怎么算的。
 * 算过的不改；要重算是发起一次新的计费。
 */
export function PricingEvaluationsPage() {
  useChargeCodeCatalogue();
  useRefdataNames();
  const [search, setSearch] = useAddressKeyword();
  const [side, setSide] = useTabViewState<EvaluationSide>('PricingEvaluationsPage.side', 'BOTH');
  const [open, setOpen] = useTabViewState('PricingEvaluationsPage.open', false);
  const [selected, setSelected] = useTabViewState<string | null>('PricingEvaluationsPage.selected', null);
  /** 右栏里又点开的另一笔；它多半不在左边这一页上。 */
  const [beside, setBeside] = useState<string | null>(null);
  const directory = useCommercialNameDirectory();
  const suppliersOf = useCardSuppliers();

  const term = useSettledKeyword(search).trim();
  const [attempt, setAttempt] = useState(0);
  const found = useParcelSearch(term, attempt);
  // 号还在认：先按字面查着，免得把整本册子闪一遍。
  const looking = found.term !== term;
  const conditions = evaluationConditions(looking ? { term, parcels: null } : found, { side, open });
  const { answer, previous, pagination, retry } = useCatalogueCursor('pricing', conditions, listPricingEvaluations, 'listPricingEvaluations');
  const waiting = useAnswer(['pricing', 'evaluations-open'], loadOpen);
  const undone = waiting.answer?.kind === 'outcome' ? (waiting.answer.body.page.total ?? 0) : 0;
  const body = answer?.kind === 'outcome' ? answer.body : answer === null ? previous?.body : undefined;
  const rows = body?.evaluations ?? [];

  // 带着计费编号过来的，就是要看那一笔。
  const arrived = useRef('');
  useEffect(() => {
    // 中间搜过别的，再带同一个编号来还是要打开。
    if (arrived.current !== term) arrived.current = '';
    const one = answer?.kind === 'outcome' ? answer.body.evaluations.find((row) => row.evaluationId === term) : undefined;
    if (!one || arrived.current === term) return;
    arrived.current = term;
    setSelected(one.evaluationId);
    setBeside(null);
  }, [answer, term]);

  const numberOf = useParcelNumbers(rows.flatMap((row) => (row.facts && hasWaybill(row.facts) ? [row.facts.subject!.id] : [])));
  const names = useMemo<EvaluationNames>(
    () => ({
      scope: (scope) => directory.scopes.get(scope) ?? scope,
      product: (product) => directory.serviceProducts.get(product) ?? product,
      suppliers: (planId) => suppliersOf(planId).map((id) => directory.parties.get(id) ?? id).join('、'),
      parcel: (facts) => (facts && hasWaybill(facts) ? numberOf(facts.subject!.id) : noNumber),
    }),
    [directory, suppliersOf, numberOf],
  );
  const columns = useMemo(() => columnsOf(names), [names]);
  const pick = (id: string | null) => {
    setSelected(id);
    setBeside(null);
  };
  const show = (id: string) => (rows.some((row) => row.evaluationId === id) ? pick(id) : setBeside(id));
  const seg = (label: string, choices: readonly { key: string; text: string; on: boolean; run: () => void }[]) => (
    <span role="group" aria-label={label} className="bp-seg w-fit type-body">
      {choices.map((c) => (
        <button key={c.key} type="button" aria-pressed={c.on} onClick={c.run}>
          {c.text}
        </button>
      ))}
    </span>
  );
  const unread = !looking && term !== '' && !!found.unread;
  const said = looking || term === '' ? '' : found.parcels ? `「${term}」是 ${found.parcels.length} 件货；装袋一起算的运费按袋号找` : unread ? '没认出是不是运单号，刷新再试' : '';

  return (
    <WorkbenchPageTemplate<PricingEvaluationRecord>
      title={info.title}
      viewStateKey="pricing-evaluation"
      subtitle="每算一次价留一笔：哪件货、照什么算、收多少"
      onRefresh={() => {
        retry();
        waiting.retry();
        setAttempt((n) => n + 1);
      }}
      refreshing={answer === null}
      search={{ value: search, onChange: setSearch, placeholder: '运单号、包裹号、价卡或计费编号' }}
      extraFilters={
        <span className="flex flex-wrap items-center gap-3">
          {seg('哪边的价', (['BOTH', 'SELL', 'BUY'] as const).map((key) => ({ key, text: evaluationSideWords[key], on: side === key, run: () => setSide(key) })))}
          {seg('算成没有', [
            { key: 'all', text: '全部', on: !open, run: () => setOpen(false) },
            { key: 'open', text: undone ? `还没算成 ${undone}` : '还没算成', on: open, run: () => setOpen(true) },
          ])}
          {said ? <span className="type-body text-idpxyz-breadcrumb">{said}</span> : null}
        </span>
      }
      pagination={pagination}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.evaluationId}
      selectedKey={selected}
      onSelect={pick}
      renderDetail={(key) => {
        const id = beside ?? key;
        return <EvaluationSheet id={id} record={rows.find((row) => row.evaluationId === id)} names={names} onOpen={show} onClose={() => pick(null)} />;
      }}
      noMatchText={unread ? '运单号这会儿查不了，只按包裹号、价卡和计费编号找过，没有对得上的。' : open ? '没有还没算成的。' : '没有对得上的计费记录。'}
      onClearFilters={() => {
        setSearch('');
        setSide('BOTH');
        setOpen(false);
      }}
      viewState={catalogueViewState(looking && rows.length === 0 ? null : (answer ?? (body ? { kind: 'outcome', status: 200, body } : null)), rows.length, retry, {
        module: info,
        endpoint: 'GET /pricing-evaluations',
        emptyTitle: '还没有计费记录',
        emptyDescription: '运单受理、收寄以后系统按价卡算价，每算一次这里多一笔。',
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}
