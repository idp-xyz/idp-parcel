import { useState } from 'react';
import { CircleHelp, FileSpreadsheet, Layers } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { Small } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head, useWho } from '../operations/TransportSheets';
import { linkClass } from '../party/party-workspace-parts';
import { voucherKindLabel } from '../ledger-books/ledger-books-words';
import { formatMoney } from '../settlement/money';
import { technicalRows } from '../settlement/ops-ui';
import { downloadVoucherFile, listVoucherSources, type LedgerBookRecord, type VoucherBatchMove, type VoucherBatchRecord, type VoucherGapRecord, type VoucherRecord } from '../settlement/voucher-api';
import { ReadAgain } from '../shipment-request/label-fields';
import { Reading } from '../shipment-request/sheet-parts';
import { vouchersPage } from './vouchers-address';
import { loadBatch } from './vouchers-books';
import { batchName, batchNote, batchPill, entryTotals, eventWord, gapAdvice, monthName, numberRange, originalText, sourceNumber, sourceText, sourceWord } from './vouchers-words';
import type { BatchHands } from './VoucherTables';

// 右栏：一张凭证的分录与来源，一样缺的东西挡住了谁，一批凭证的经过、下载与接着办的。

const minute = (at: string) => formatInstant(at, { precision: 'minute' });
const Row = ({ first, second, amount }: { first: string; second: string; amount: string }) => (
  <li className="flex items-start justify-between gap-3">
    <span className="min-w-0">
      <span className="block break-words text-idpxyz-textBright">{first}</span>
      <Small>{second}</Small>
    </span>
    <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{amount}</span>
  </li>
);

// ── 一张凭证 ──

const amountCell = 'whitespace-nowrap py-1.5 pl-3 text-right align-top font-mono tabular-nums';
/** 借方在前、贷方缩进，两边各合计一遍。 */
function Entries({ voucher, book }: { voucher: VoucherRecord; book: string }) {
  const totals = entryTotals(voucher.entries);
  const foreign = voucher.currency !== book;
  const show = (minor: string) => formatMoney(minor, '', book);
  return (
    <table className="w-full type-body" aria-label="分录">
      <thead className="text-idpxyz-breadcrumb">
        <tr>
          <th className="py-1 text-left font-normal">科目</th>
          <th className="py-1 pl-3 text-right font-normal">借方</th>
          <th className="py-1 pl-3 text-right font-normal">贷方</th>
        </tr>
      </thead>
      <tbody>
        {voucher.entries.map((entry, at) => (
          <tr key={at} className="border-t border-idpxyz-border">
            <td className={`py-1.5 align-top ${entry.debit ? '' : 'pl-5'}`}>
              <span className="block break-words text-idpxyz-textBright">{entry.accountName || entry.account}</span>
              <Small>{`${entry.account}${foreign ? ` · ${formatMoney(entry.originalMinor, voucher.currency)}` : ''}`}</Small>
            </td>
            <td className={amountCell}>{entry.debit ? show(entry.bookMinor) : ''}</td>
            <td className={amountCell}>{entry.debit ? '' : show(entry.bookMinor)}</td>
          </tr>
        ))}
        <tr className="border-t border-idpxyz-border text-idpxyz-breadcrumb">
          <td className="py-1.5">合计</td>
          <td className={amountCell}>{show(totals.debit)}</td>
          <td className={amountCell}>{show(totals.credit)}</td>
        </tr>
      </tbody>
    </table>
  );
}
/** 一张合得多的先摆头一批。 */
const shownAtFirst = 20;
function Sources({ batch, voucher }: { batch: string; voucher: VoucherRecord }) {
  const { answer, retry } = useAnswer(['settlement', 'voucher-sources', batch, voucher.number], () => listVoucherSources(batch, voucher.number));
  const [all, setAll] = useState(false);
  if (!answer) return <Reading />;
  if (answer.kind !== 'outcome') return <ReadAgain what="由哪些业务合成" retry={retry} />;
  const { sources, truncated } = answer.body;
  return (
    <>
      <ul aria-label="由哪些业务合成" className="space-y-2">
        {(all ? sources : sources.slice(0, shownAtFirst)).map(({ key, kind, document, date, amountMinor, currency }) => (
          <Row key={key} first={sourceWord(kind)} second={`${document || sourceNumber(key)}，${date}`} amount={formatMoney(amountMinor, currency)} />
        ))}
      </ul>
      {!all && sources.length > shownAtFirst ? (
        <button type="button" className={linkClass} onClick={() => setAll(true)}>
          {`再看其余 ${sources.length - shownAtFirst} 条`}
        </button>
      ) : null}
      {truncated && (all || sources.length <= shownAtFirst) ? <Small>{`一共 ${voucher.sources} 条，这里只列头 ${sources.length} 条`}</Small> : null}
    </>
  );
}
export function VoucherSheet({ voucher, number, book, batch, onClose }: { voucher: VoucherRecord; /** 生成以后是几号；勾了别的、这张不出，就没有。 */ number?: number; book: string; /** 已经生成的，是哪一批的。 */ batch?: string; onClose: () => void }) {
  const { kind, date, party, partyName, partyCode, currency, rate, series, seriesVersion, document, sources } = voucher;
  return (
    <Frame icon={FileSpreadsheet} title={number === undefined ? '这张这回不出' : `凭证 ${number} 号`} intro={voucher.summary} actions={[]} onClose={onClose}>
      <p className="font-mono type-title tabular-nums text-idpxyz-textBright">{formatMoney(voucher.bookMinor, book)}</p>
      <Part title="分录">
        <Entries voucher={voucher} book={book} />
      </Part>
      <Part title="凭证上写的">
        <Facts
          rows={[
            ['种类', voucherKindLabel(kind)],
            ['日期', date],
            ['往来单位', partyName || party],
            ['在财务系统里的编码', partyCode],
            ['单据', document ?? ''],
            ['原币', originalText(voucher, book)],
          ]}
        />
      </Part>
      <Part title={`由 ${sources} 条业务合成`}>{batch ? <Sources batch={batch} voucher={voucher} /> : <p className="text-idpxyz-breadcrumb">生成以后，在「出过的批次」里能逐条看。</p>}</Part>
      <TechnicalDetails rows={technicalRows([{ label: '往来单位编号', value: party }, { label: '记账汇率', value: currency === book ? '' : rate }, { label: '汇率取自', value: series ? `${series}${seriesVersion ? ` ${seriesVersion}` : ''}` : '' }])} />
    </Frame>
  );
}

// ── 缺的一样 ──

export function GapSheet({ gap, entity, onClose }: { gap: VoucherGapRecord; entity: string; onClose: () => void }) {
  const { title, how, fix } = gapAdvice(gap, entity);
  return (
    <Frame icon={CircleHelp} title={title} intro={`挡住了 ${gap.sources} 条业务，这回编不成凭证`} actions={fix ? [{ label: fix.label, title: how, main: true, run: () => void (window.location.hash = fix.href) }] : []} onClose={onClose}>
      <Part title="怎么补">
        <p>{how}。</p>
        {fix ? <p className="text-idpxyz-breadcrumb">补好回到这里刷新，它们就编进凭证里了。</p> : null}
      </Part>
      <Part title="挡住了哪些业务">
        <ul aria-label="挡住了哪些业务" className="space-y-1.5">
          {gap.samples.map((sample) => (
            <li key={sample} className="break-all">
              {sourceText(sample)}
            </li>
          ))}
        </ul>
        {gap.sources > gap.samples.length ? <Small>{`一共 ${gap.sources} 条，这里只列头 ${gap.samples.length} 条`}</Small> : null}
      </Part>
    </Frame>
  );
}

// ── 一批 ──

/** 下载导入文件：账套里有几套版式就列几套，头一套是默认的。读不到账套时照默认的下，不挡。 */
function Files({ batch, layouts }: { batch: VoucherBatchRecord; layouts: readonly string[] }) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState('');
  const save = async (layout: string, key: string) => {
    setBusy(key);
    const answer = await downloadVoucherFile(batch.batch, layout);
    setBusy('');
    if (answer.kind !== 'file') {
      const gone = 'code' in answer && answer.code === 'VOUCHER_LAYOUT_NOT_FOUND';
      return addToast({ type: 'error', title: '没有下载下来', message: gone ? `账套设置里已经没有「${layout}」这套版式了，刷新以后换一套。` : answer.kind === 'notGranted' ? '你没有看凭证的权限，请管理员在「操作者与授予」里授予。' : '没有等到文件，过一会儿再点一次。', duration: 6_000 });
    }
    const url = URL.createObjectURL(answer.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = answer.fileName;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <ul aria-label="导入文件的版式" className="space-y-1.5">
      {(layouts.length ? layouts : ['']).map((layout, at) => (
        <li key={layout} className="flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">
            {layout || '账套默认的版式'}
            {at === 0 && layouts.length > 1 ? <span className="text-idpxyz-breadcrumb">（默认）</span> : null}
          </span>
          <button type="button" className={linkClass} disabled={!!busy} aria-label={`下载${layout || '导入文件'}`} onClick={() => void save(layout, layout || '-')}>
            {busy === (layout || '-') ? '正在下载…' : '下载'}
          </button>
        </li>
      ))}
    </ul>
  );
}
export function BatchSheet({ id, nameOf, books, hands, onMove, onLook, onClose }: { id: string; nameOf: (company: string) => string; books: readonly LedgerBookRecord[]; hands: BatchHands; onMove: (move: VoucherBatchMove, batch: VoucherBatchRecord) => void; onLook: (batch: string) => void; onClose: () => void }) {
  const { answer, retry } = useAnswer(['settlement', 'voucher-batch', id], () => loadBatch(id));
  const who = useWho();
  const row = answer?.kind === 'outcome' ? answer.body : null;
  if (!row) return <SheetWaiting page={vouchersPage} endpoint="GET /settlement-voucher-batches" icon={Layers} id="这一批凭证" answer={answer} retry={retry} gone="没有这一批凭证。" onClose={onClose} />;
  const { state, legalEntity, period, bookMinor, bookCurrency, firstNumber, lastNumber, vouchers, sources, events, bookRevision } = row;
  const layouts = books.find((book) => book.legalEntity === legalEntity)?.layouts.map(({ name }) => name) ?? [];
  const actions: SheetAction[] = [
    ...(state === 'GENERATED' && hands.mayPrepare ? [{ label: '作废重出', title: '里面的业务放回去，可以重新出', run: () => onMove('void', row) }] : []),
    ...(state === 'POSTED' && hands.mayPost ? [{ label: '撤回已入账', title: '财务系统里删掉或冲销了，才撤回', run: () => onMove('withdraw', row) }] : []),
    ...(state === 'GENERATED' && hands.mayPost ? [{ label: '登记已入账', title: '财务系统里导进去、审核过了，回来登一笔', main: true, run: () => onMove('post', row) }] : []),
  ];
  return (
    <Frame icon={Layers} title={batchName(row)} intro={nameOf(legalEntity)} actions={actions} onClose={onClose}>
      <Head pill={batchPill(row)}>{batchNote(row)}</Head>
      <Part title="这一批">
        <Facts
          rows={[
            ['会计期间', monthName(period)],
            ['凭证号', numberRange(firstNumber, lastNumber)],
            ['金额', formatMoney(bookMinor, bookCurrency)],
            ['由几条业务合成', `${sources} 条`],
          ]}
        />
        <button type="button" className={linkClass} onClick={() => onLook(id)}>
          {`看里面的 ${vouchers} 张凭证`}
        </button>
      </Part>
      <Part title="下载导入文件">
        {state === 'VOIDED' ? <p className="text-idpxyz-breadcrumb">已经作废，下载的文件名上会写明；别再导进财务系统。</p> : null}
        <Files batch={row} layouts={layouts} />
      </Part>
      <Part title="经过">
        <ol aria-label="经过" className="space-y-2">
          {events.map(({ event, at, operator, reason }) => (
            <li key={`${event}/${at}`}>
              <span className="block text-idpxyz-textBright">{eventWord(event)}</span>
              <Small>{`${who(operator)}，${minute(at)}`}</Small>
              {reason ? <Small>{reason}</Small> : null}
            </li>
          ))}
        </ol>
      </Part>
      <TechnicalDetails rows={technicalRows([{ label: '批号', value: id }, { label: '公司编号', value: legalEntity }, { label: '照第几版账套设置编的', value: String(bookRevision) }])} />
    </Frame>
  );
}
