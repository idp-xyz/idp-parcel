import '../pricing/quote-paper.css';
import paperCss from '../pricing/quote-paper.css?inline';
import { useRef } from 'react';
import { ArrowLeft, FileSpreadsheet, Printer } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useAnswer } from '../../query/answers';
import { downloadTextFile } from '../../templates/download-text-file';
import { printPaper } from '../../templates/print-paper';
import { goodsNames } from '../exceptions/exception-words';
import type { TransportNames } from '../operations/use-transport-names';
import { shorten } from '../party/party-network';
import { linkClass } from '../party/party-workspace-parts';
import { currencyMinorScale } from '../refdata-names';
import { formatMoney, majorOfMinor } from '../settlement/money';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { loadStatementWhole, type StatementInHand } from './statements-books';
import { dayOf } from './StatementSheets';
import { customerOf } from './StatementsTables';
import { byShipment, lotText, periodText, rowsOf, sheetOf, sumOf, type StatementRow } from './statements-words';

/** 给客户的对账单：打印或存成 PDF 发出去；要逐笔核对、导进自己系统的客户，另给一份表格。 */
export function StatementPaper({ number, names, onClose }: { number: string; names: TransportNames; onClose: () => void }) {
  const paper = useRef<HTMLElement>(null);
  const { answer, retry } = useAnswer(['settlement', 'statement', number], () => loadStatementWhole(number));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const rows = found ? rowsOf(found.lines, dayOf) : { charges: [], adjustments: [], compensations: [] };
  const parcels = [...new Set([...rows.charges, ...rows.adjustments, ...rows.compensations].flatMap((row) => row.parcels))];
  const numberOf = useParcelNumbers(parcels);
  const nameOf = goodsNames(parcels, numberOf);
  const cells = parcels.map(numberOf);
  const asking = cells.some(({ unread, note }) => unread && !note);
  const unnumbered = cells.some(({ unread, note }) => unread && note);
  const customer = found ? customerOf(found.statement, names) : '';
  const name = `对账单-${shorten(customer)}-${number}${found?.statement.voidedAt ? '-已作废' : ''}`.replace(/[\\/:*?"<>|]/g, ' ');
  // 小数位没读到，金额会写成最小单位的数，大出百倍：不摆、不印、不下载。
  const scale = found ? currencyMinorScale(found.statement.currency) : undefined;
  const table = () => {
    if (!found) return;
    const { statement } = found;
    const all = [...byShipment(rows.charges, nameOf), ...byShipment(rows.adjustments, nameOf), ...byShipment(rows.compensations, nameOf)];
    const text = sheetOf(
      ['对账单号', '运单号', '包裹号', '费用', '日期', '币种', '金额'],
      all.map(({ parcels: held, what, day, minor, original }) => ({ texts: [statement.statementNumber, [...new Set(held.map((parcel) => numberOf(parcel).documentNumber ?? ''))].filter(Boolean).join(' '), held.map(parcelNoOf).join(' '), original ? `${what}（原单 ${original}）` : what, day, statement.currency], amount: majorOfMinor(minor, scale ?? 0) })),
    );
    downloadTextFile(`${name}.csv`, text, 'text/csv;charset=utf-8');
  };
  const ready = !!found && !asking && scale !== undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-3">
        <Button variant="outline" size="sm" onClick={onClose}>
          <ArrowLeft aria-hidden className="mr-1 h-3.5 w-3.5" />
          返回
        </Button>
        <h1 className="type-title font-semibold text-idpxyz-textBright">给客户的对账单</h1>
        <span className="type-body text-idpxyz-breadcrumb">{found?.statement.voidedAt ? '已作废，只供留底，不要再发给客户' : '系统不会替你发给客户，印出来或存成 PDF 再发'}</span>
        <span className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={!ready} title="一笔一行：客户要逐笔核对，或导进自己的系统时用；用 Excel 打得开" onClick={table}>
            <FileSpreadsheet aria-hidden className="mr-1 h-3.5 w-3.5" />
            下载逐笔表格
          </Button>
          <Button variant="default" size="sm" className={primaryActionClass} disabled={!ready} onClick={() => paper.current && printPaper(paper.current, name, paperCss)}>
            <Printer aria-hidden className="mr-1 h-3.5 w-3.5" />
            打印或存成 PDF
          </Button>
        </span>
      </div>
      {unnumbered ? (
        <p role="status" className="shrink-0 border-b border-idpxyz-border px-6 py-2 type-body text-[color:var(--ds-status-warning-fg)]">
          运单号这次没有读到，纸上先写的是包裹号；返回再打开一次。
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto bg-idpxyz-sidebar p-6">
        {ready ? (
          <Paper ref={paper} inHand={found} rows={rows} nameOf={nameOf} customer={customer} company={found.statement.legalEntity ? names.who(found.statement.legalEntity) : ''} />
        ) : (
          <p role={answer && !found ? 'alert' : 'status'} className="mx-auto max-w-prose py-16 text-center type-body text-idpxyz-text">
            {answer && !found ? '这张对账单没有读到。' : found && !asking ? `${found.statement.currency} 有几位小数还没读到，金额先不写出来。一直这样就刷新网页再打开。` : '正在读…'}
            {answer && !found ? (
              <button type="button" className={linkClass + ' ml-2'} onClick={retry}>
                再读一次
              </button>
            ) : null}
          </p>
        )}
      </div>
    </div>
  );
}

function Rows({ title, rows, currency, nameOf }: { title: string; rows: readonly StatementRow[]; currency: string; nameOf: (parcel: string) => string }) {
  if (!rows.length) return null;
  const dated = rows.some(({ day }) => day);
  return (
    <section>
      <h2>{title}</h2>
      <table className="qp-grid qp-lines">
        <thead>
          <tr>
            <th>运单号</th>
            <th>费用</th>
            {dated ? <th>日期</th> : null}
            <th>{`金额（${currency}）`}</th>
          </tr>
        </thead>
        <tbody>
          {byShipment(rows, nameOf).map(({ key, parcels, what, day, minor, original }) => (
            <tr key={key}>
              <td>{lotText(parcels, nameOf, '')}</td>
              <td>{original ? `${what}（原单 ${original}）` : what}</td>
              {dated ? <td>{day}</td> : null}
              <td>{formatMoney(minor.toString(), '', currency)}</td>
            </tr>
          ))}
          {rows.length > 1 ? (
            <tr>
              <td colSpan={dated ? 3 : 2}>{`小计 ${rows.length} 笔`}</td>
              <td>{formatMoney(sumOf(rows).toString(), '', currency)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}
function Paper({ ref, inHand: { statement }, rows, nameOf, customer, company }: { ref: React.Ref<HTMLElement>; inHand: StatementInHand; rows: ReturnType<typeof rowsOf>; nameOf: (parcel: string) => string; customer: string; company: string }) {
  const { currency } = statement;
  const total = BigInt(statement.totalAmount);
  const received = BigInt(statement.receivedAmount ?? '0');
  const left = total - received;
  const table = { currency, nameOf };
  return (
    <article ref={ref} className="quote-paper" aria-label="给客户的对账单">
      <header>
        <h1>对账单</h1>
        <span className="qp-from">{company}</span>
      </header>
      {statement.voidedAt ? <p className="qp-void">已作废，不作为付款依据</p> : null}
      <dl>
        <dt>客户</dt>
        <dd>{customer}</dd>
        <dt>对账单号</dt>
        <dd>{statement.statementNumber}</dd>
        <dt>账期</dt>
        <dd>{periodText(statement.period).replace(/^账期 /, '')}</dd>
        <dt>出单日期</dt>
        <dd>{dayOf(statement.publishedAt)}</dd>
        <dt>{total < 0n ? '应退合计' : '应付合计'}</dt>
        <dd>
          <strong>{formatMoney((total < 0n ? -total : total).toString(), currency)}</strong>
        </dd>
        {received ? (
          <>
            <dt>{received < 0n ? '已退' : '已付'}</dt>
            <dd>{formatMoney((received < 0n ? -received : received).toString(), currency)}</dd>
            <dt>{left < 0n ? '应退余额' : '还应付'}</dt>
            <dd>{formatMoney((left < 0n ? -left : left).toString(), currency)}</dd>
          </>
        ) : null}
      </dl>
      <Rows title="费用" rows={rows.charges} {...table} />
      <Rows title="调整" rows={rows.adjustments} {...table} />
      <Rows title="抵减的赔付" rows={rows.compensations} {...table} />
      <footer>哪一笔有疑问，请告诉我们对账单号、运单号和费用名称。</footer>
    </article>
  );
}
