import { useRef, useState } from 'react';
import type { WorkbenchColumn } from '../../templates';
import type { ApiResult } from '../catalogue-api';
import type { CatalogueFacets } from '../catalogue-query';
import { useWho } from '../operations/TransportSheets';
import { bookOf, Only, tickColumn, type BookProps } from '../operations/book';
import { Act, Moment, Quiet, Standing, TwoLines } from '../operations/node-ops-parts';
import { voucherKindLabel } from '../settlement/ledger-books';
import { ledgerBooksHash } from '../settlement/ledger-books-address';
import { formatMoney } from '../settlement/money';
import { ReadAgain } from '../shipment-request/label-fields';
import type { VoucherBatchMove, VoucherBatchRecord, VoucherGapRecord, VoucherPreviewResponseBody, VoucherRecord } from '../settlement/voucher-api';
import { batchStates, vouchersPage, type VoucherPlace, type VoucherShow } from './vouchers-address';
import { loadBatches, type Company } from './vouchers-books';
import { batchName, batchPill, earlierOf, eventWord, gapAdvice, gapKey, gapsMatching, holdOf, kindOptions, lastEvent, monthName, numberRange, originalText, pickedNumbers, sourceText, stateWord, taskWords, vouchersMatching } from './vouchers-words';

// 记账凭证页的几张表：先选哪家公司；这个月能出的凭证，缺东西出不了的；出过的批次，一批里的凭证。点一行开右栏。

const { usePage, Book } = bookOf({ page: vouchersPage, prefix: 'vouchers', endpoint: 'GET /settlement-voucher-batches' });
export const voucherHints: Readonly<Record<VoucherShow | 'companies' | 'gaps', string>> = { companies: '搜公司名称…', draft: '搜往来单位、编码、摘要…', gaps: '搜缺什么、哪一条业务…', batches: '搜会计期间，如 2026-12' };
const go = (href: string) => () => {
  window.location.hash = href;
};

/** 整册一次读回的，在屏上一页一页翻。 */
const pageSize = 100;
function usePaged<Row>(rows: readonly Row[]) {
  const [asked, setAsked] = useState(1);
  const last = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(asked, last);
  return {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: last > 1 ? { mode: 'cursor' as const, page, size: pageSize, total: rows.length, next: page < last ? String(page + 1) : null, onPrevious: () => setAsked(page - 1), onNext: () => setAsked(page + 1) } : undefined,
  };
}
interface Read {
  answer: ApiResult<unknown> | null;
  retry: () => void;
}

// ── 哪家公司 ──

export function CompaniesTable({ companies, read, unread, onBatches, ...table }: BookProps & { companies: readonly Company[]; read: Read; /** 哪几样没读到：没读到的不能说成没有。 */ unread: { books: boolean; standings: boolean }; onBatches: (company: string) => void }) {
  const wanted = table.search.trim().toLowerCase();
  const { rows, pagination } = usePaged(companies.filter(({ id, name }) => !wanted || [id, name].some((text) => text.toLowerCase().includes(wanted))));
  const columns: WorkbenchColumn<Company>[] = [
    { key: 'name', header: '公司主体', render: ({ id, name }) => <TwoLines first={<span className="text-idpxyz-textBright">{name}</span>} second={name === id ? undefined : <span className="font-mono">{id}</span>} /> },
    { key: 'book', header: '账套设置', minListWidth: 480, render: ({ book }) => (book ? <span className="whitespace-nowrap">设好了，用 {book.bookCurrency} 记账</span> : <Quiet>{unread.books ? '没读到' : '还没设'}</Quiet>) },
    { key: 'last', header: '最近出到', minListWidth: 620, render: ({ standing }) => (standing ? <span className="whitespace-nowrap">{monthName(standing.lastPeriod)}</span> : <Quiet>{unread.standings ? '没读到' : '还没出过'}</Quiet>) },
    { key: 'waiting', header: '待入账', right: true, minListWidth: 760, render: ({ standing }) => (standing?.waiting ? <span className="whitespace-nowrap">{standing.waiting} 批</span> : <Quiet>{unread.standings ? '没读到' : '没有'}</Quiet>) },
    { key: 'next', header: '怎么办', render: ({ id, book }) => (book || unread.books ? <Act label="出凭证" title="看这家公司能出哪些凭证" run={() => table.onPick(id)} /> : <Act label="去设账套" title="设好本位币、科目和导入文件的版式，才编得出凭证" run={go(ledgerBooksHash(id))} />) },
  ];
  return (
    <Book
      {...table}
      page={{ name: 'companies', conditions: {}, answer: read.answer, retry: read.retry, rows, pagination }}
      hint={voucherHints.companies}
      keyOf={({ id }) => id}
      columns={columns}
      queue
      extra={unread.books || unread.standings ? <ReadAgain what={[unread.books ? '各家的账套' : '', unread.standings ? '各家出到哪了' : ''].filter(Boolean).join('和')} retry={read.retry} /> : null}
      noMatch="没有匹配的公司"
      empty={{ title: '还没有公司主体', text: '凭证按公司各出各的，先把公司登上。', action: { label: '去公司主体', onClick: go('#/group-legal-entities') } }}
      menuOf={({ id, standing }) => ({ copies: [{ label: '公司编号', value: id }], steps: [...(standing || unread.standings ? [{ label: '看出过的批次', run: () => onBatches(id) }] : []), { label: '看账套设置', run: go(ledgerBooksHash(id)) }] })}
    />
  );
}

// ── 凭证 ──

function voucherColumns(book: string, numberOf: (voucher: VoucherRecord) => string): WorkbenchColumn<VoucherRecord>[] {
  return [
    { key: 'number', header: '凭证号', render: (row) => <span className="font-mono tabular-nums">{numberOf(row)}</span> },
    { key: 'date', header: '日期', minListWidth: 460, render: ({ date }) => <span className="whitespace-nowrap font-mono text-idpxyz-breadcrumb">{date}</span> },
    { key: 'summary', header: '摘要', render: ({ summary, kind }) => <TwoLines first={<span className="text-idpxyz-textBright">{summary}</span>} second={voucherKindLabel(kind)} /> },
    { key: 'party', header: '往来单位', minListWidth: 700, hideWhenDetailOpen: true, render: ({ party, partyName, partyCode }) => <TwoLines first={partyName || party} second={partyCode ? <span className="font-mono">{partyCode}</span> : undefined} /> },
    {
      key: 'amount',
      header: '金额',
      right: true,
      render: (row) => {
        const original = originalText(row, book);
        return <TwoLines first={<span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{formatMoney(row.bookMinor, book)}</span>} second={original || undefined} />;
      },
    },
    { key: 'sources', header: '合了几条业务', right: true, minListWidth: 860, hideWhenDetailOpen: true, render: ({ sources }) => <span className="whitespace-nowrap">{sources} 条</span> },
  ];
}
const voucherMenu = ({ number, party, partyCode }: VoucherRecord) => ({ copies: [{ label: '凭证号', value: String(number) }, { label: partyCode ? '往来单位编码' : '往来单位编号', value: partyCode || party }], steps: [] });
const KindFilter = ({ vouchers, kind, onKind }: { vouchers: readonly VoucherRecord[]; kind: string; onKind: (kind: string) => void }) => {
  const kinds = kindOptions(vouchers);
  return kinds.length > 1 || kind ? <Only label="凭证种类" all={`全部种类（${vouchers.length}）`} options={kinds} value={kind} onChange={onKind} /> : null;
};

/** 这个月能出的凭证，还没有落册。 */
export function DraftTable({ body, read, period, entity, ticked, onTicks, onGaps, onMonth, ...table }: BookProps & { body?: VoucherPreviewResponseBody; read: Read; period: string; entity: string; /** 勾着的几张，记编出来的号。 */ ticked: ReadonlySet<number>; /** 不能生成的人没有。 */ onTicks?: (ticked: ReadonlySet<number>) => void; onGaps: () => void; onMonth: (month: string) => void }) {
  const [kind, setKind] = useState('');
  const vouchers = body?.vouchers ?? [];
  const book = body?.bookCurrency ?? '';
  const hold = body ? holdOf(body.outcome, period) : null;
  const { rows, pagination } = usePaged(vouchersMatching(vouchers, kind, table.search));
  // 勾了几张，号就照勾着的从头排；没勾的这回不出，不占号。
  const numbers = pickedNumbers(vouchers, ticked, body?.firstNumber ?? 1);
  const columns = [
    ...(onTicks && vouchers.length > 1
      ? [
          tickColumn<VoucherRecord>({
            rows,
            keyOf: ({ number }) => String(number),
            able: () => true,
            ticked: new Map(vouchers.flatMap((each) => (ticked.has(each.number) ? [[String(each.number), each] as const] : []))),
            onTick: (some, on) => {
              const next = new Set(ticked);
              for (const [, { number }] of some) if (on) next.add(number);
              else next.delete(number);
              onTicks(next);
            },
          }),
        ]
      : []),
    ...voucherColumns(book, ({ number }) => (ticked.size ? String(numbers.get(number) ?? '—') : String(number))),
  ];
  const blocked = body?.blocked ?? 0;
  const earlier = body ? earlierOf(body) : null;
  return (
    <Book
      {...table}
      page={{ name: 'draft', conditions: {}, answer: read.answer, retry: read.retry, rows, pagination }}
      hint={voucherHints.draft}
      keyOf={({ number }) => String(number)}
      columns={columns}
      queue
      narrowed={!!kind}
      onClear={() => setKind('')}
      noMatch="没有匹配的凭证"
      empty={
        hold
          ? { title: hold.title, text: hold.text, ...(hold.book ? { action: { label: '去账套设置', onClick: go(ledgerBooksHash(entity)) } } : {}) }
          : blocked
            ? { title: '这个月的都缺东西，还编不出来', text: `有 ${blocked} 条业务等着出凭证，补上缺的就能出。`, action: { label: '看缺什么', onClick: onGaps } }
            : { title: `${monthName(period)}没有要出的凭证`, text: '确认了的费用、赔付、应付、追偿和收付款，要么都出过了，要么还没有。' }
      }
      extra={
        <>
          <KindFilter vouchers={vouchers} kind={kind} onKind={setKind} />
          {earlier && vouchers.length ? (
            <span role="status" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
              {`其中 ${earlier.count} 条是更早月份的业务，现在出会记进 ${monthName(period)}`}
              <Act label={`改出 ${monthName(earlier.month)}的`} title="要记回原来的月份，先出那个月的" run={() => onMonth(earlier.month)} />
            </span>
          ) : null}
        </>
      }
      menuOf={voucherMenu}
    />
  );
}

/** 编不成凭证的：同一样缺的合成一行。 */
export function GapsTable({ gaps, entity, read, onAll, ...table }: BookProps & { gaps: readonly VoucherGapRecord[]; entity: string; read: Read; onAll: () => void }) {
  const { rows, pagination } = usePaged(gapsMatching(gaps, entity, table.search));
  const columns: WorkbenchColumn<VoucherGapRecord>[] = [
    { key: 'what', header: '缺什么', render: (gap) => <span className="block break-words text-idpxyz-textBright">{gapAdvice(gap, entity).title}</span> },
    { key: 'how', header: '怎么补', minListWidth: 620, hideWhenDetailOpen: true, render: (gap) => <span className="block break-words">{gapAdvice(gap, entity).how}</span> },
    { key: 'hit', header: '挡住了', right: true, render: ({ sources, samples }) => <span className="whitespace-nowrap" title={samples.map(sourceText).join('\n')}>{sources} 条</span> },
    {
      key: 'next',
      header: '怎么办',
      minListWidth: 400,
      render: (gap) => {
        const { fix, how } = gapAdvice(gap, entity);
        return fix ? <Act label={fix.label} title={how} run={go(fix.href)} /> : <Quiet title={how}>手工记</Quiet>;
      },
    },
  ];
  return (
    <Book
      {...table}
      page={{ name: 'gaps', conditions: {}, answer: read.answer, retry: read.retry, rows, pagination }}
      hint={voucherHints.gaps}
      keyOf={gapKey}
      columns={columns}
      queue
      noMatch="这一队里没有匹配的"
      empty={{ title: taskWords.gaps.none, text: '这个月的业务都编得成凭证。', action: { label: '看能出的凭证', onClick: onAll } }}
      menuOf={(gap) => {
        const { fix } = gapAdvice(gap, entity);
        return { copies: gap.samples.slice(0, 1).map((sample) => ({ label: '头一条业务', value: sourceText(sample) })), steps: fix ? [{ label: fix.label, run: go(fix.href) }] : [] };
      }}
    />
  );
}

// ── 批次 ──

export interface BatchHands {
  mayPost: boolean;
  mayPrepare: boolean;
}
export function BatchesTable({ place, nameOf, several, hands, onOnly, onClear, onAll, onMove, onDraft, onLook, ...table }: BookProps & { place: VoucherPlace; nameOf: (company: string) => string; /** 不止一家公司，行上写明是哪家的。 */ several: boolean; hands: BatchHands; onOnly: (only: string) => void; onClear: () => void; onAll: () => void; onMove: (move: VoucherBatchMove, batch: VoucherBatchRecord) => void; onDraft: () => void; onLook: (batch: string) => void }) {
  const { task, only, entity } = place;
  const who = useWho();
  const state = task === 'post' ? 'GENERATED' : only;
  const phrase = table.search.trim();
  const page = usePage(`batches.${task || 'all'}`, { ...(phrase ? { q: phrase } : {}), filters: { ...(entity ? { legalEntity: [entity] } : {}), ...(state ? { state: [state] } : {}) } }, loadBatches, (body) => body.batches, 'settlement');
  // 各步的件数跟着眼前的条件数；换条件等答复的那一会儿照旧摆着上一份。
  const counts = useRef<CatalogueFacets>(undefined);
  if (page.answer?.kind === 'outcome') counts.current = page.answer.body.facets;
  const facets = counts.current;
  const states = batchStates.flatMap((value) => {
    const count = facets?.state?.find((each) => each.value === value)?.count ?? 0;
    return count || value === only ? [{ value, label: count ? `${stateWord(value)}（${count}）` : stateWord(value) }] : [];
  });
  const columns: WorkbenchColumn<VoucherBatchRecord>[] = [
    { key: 'batch', header: '哪一批', render: (row) => <TwoLines first={<span className="whitespace-nowrap text-idpxyz-textBright">{batchName(row)}</span>} second={several ? nameOf(row.legalEntity) : undefined} /> },
    { key: 'numbers', header: '凭证号', minListWidth: 480, render: ({ firstNumber, lastNumber, vouchers }) => <TwoLines first={<span className="whitespace-nowrap font-mono tabular-nums">{numberRange(firstNumber, lastNumber)}</span>} second={`${vouchers} 张`} /> },
    { key: 'amount', header: '金额', right: true, minListWidth: 420, render: ({ bookMinor, bookCurrency }) => <span className="whitespace-nowrap font-mono tabular-nums">{formatMoney(bookMinor, bookCurrency)}</span> },
    { key: 'state', header: '走到哪了', render: (row) => <Standing pill={batchPill(row)} note={row.state === 'GENERATED' ? undefined : lastEvent(row)?.reason} /> },
    {
      key: 'last',
      header: '最近一次',
      minListWidth: 900,
      hideWhenDetailOpen: true,
      render: (row) => {
        const last = lastEvent(row);
        return last ? <TwoLines first={`${who(last.operator)} ${eventWord(last.event)}`} second={<Moment at={last.at} />} /> : null;
      },
    },
    {
      key: 'next',
      header: '怎么办',
      minListWidth: 600,
      render: (row) => (row.state !== 'GENERATED' ? null : hands.mayPost ? <Act label="登记已入账" title="财务系统里导进去、审核过了，回来登一笔" run={() => onMove('post', row)} /> : <Quiet title="要有「登记凭证已入账」的权限">等登记入账</Quiet>),
    },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={voucherHints.batches}
      keyOf={({ batch }) => batch}
      columns={columns}
      queue={!!task}
      narrowed={!task && (!!only || !!entity)}
      onClear={onClear}
      noMatch={task ? '这一队里没有匹配的' : '没有匹配的批次'}
      empty={task ? { title: taskWords.post.none, text: '出过的凭证都登了已入账。', action: { label: '看各批', onClick: onAll } } : { title: '还没有出过凭证', text: '在「出凭证」里看过这个月的，生成一批，就列在这里。', action: { label: '去出凭证', onClick: onDraft } }}
      extra={!task && states.length > 1 ? <Only label="走到哪了" all="哪一步都看" options={states} value={only} onChange={onOnly} /> : null}
      menuOf={(row) => ({
        copies: [{ label: '批号', value: row.batch }],
        steps: [
          ...(row.state === 'GENERATED' && hands.mayPost ? [{ label: '登记已入账', run: () => onMove('post', row) }] : []),
          { label: '看里面的凭证', run: () => onLook(row.batch) },
        ],
      })}
    />
  );
}

/** 一批里的各张凭证。 */
export function BatchVouchersTable({ vouchers, book, read, ...table }: BookProps & { vouchers: readonly VoucherRecord[]; book: string; read: Read }) {
  const [kind, setKind] = useState('');
  const { rows, pagination } = usePaged(vouchersMatching(vouchers, kind, table.search));
  // 册上没有这一批，照没有说，不说成没有读到。
  const gone = read.answer?.kind === 'callerProblem' && read.answer.code === 'VOUCHER_BATCH_NOT_FOUND';
  return (
    <Book
      {...table}
      page={{ name: 'batch', conditions: {}, answer: gone ? { kind: 'outcome', status: 200, body: null } : read.answer, retry: read.retry, rows, pagination }}
      hint={voucherHints.draft}
      keyOf={({ number }) => String(number)}
      columns={voucherColumns(book, ({ number }) => String(number))}
      queue
      narrowed={!!kind}
      onClear={() => setKind('')}
      noMatch="没有匹配的凭证"
      empty={{ title: '没有这一批凭证', text: '地址里写的批号不在册上。回到各批再找。' }}
      extra={<KindFilter vouchers={vouchers} kind={kind} onKind={setKind} />}
      menuOf={voucherMenu}
    />
  );
}
