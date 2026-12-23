import './quote-paper.css';
import paperCss from './quote-paper.css?inline';
import { useRef, useState } from 'react';
import { ArrowLeft, FileSpreadsheet, Printer } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { currentDisplayTimeZone } from '../moment';
import { dayText, shorten, untilText } from '../party/party-network';
import { linkClass } from '../party/party-workspace-parts';
import { downloadQuotationWorkbook, type QuotationListItem } from './quotation-api';
import { quotationValidityText } from './quotation-reading';
import type { PriceCardContentView } from './price-card-content';
import { useCardWorkbook } from './use-card-workbook';
import { writeIssue } from './RateForm';

const fileNameOf = (item: QuotationListItem) => `报价单-${shorten(item.counterpartyName)}-${item.quotationId}${item.void ? '-已作废' : ''}`.replace(/[\\/:*?"<>|]/g, ' ');

/** 只印这一张纸：整页在一层层滚动框里，直接印页面只出得来第一屏。 */
function printPaper(paper: HTMLElement, name: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
  document.body.append(frame);
  const sheet = frame.contentDocument!;
  sheet.title = name;
  const style = sheet.createElement('style');
  // 纸边由打印的页边距留，这里不再垫一层。
  style.textContent = paperCss + '\nbody{margin:0}.quote-paper{padding:0;max-width:none;box-shadow:none}';
  sheet.head.append(style);
  sheet.body.append(sheet.importNode(paper, true));
  // 存成 PDF 时默认的文件名取自整页的标题。
  const title = document.title;
  const done = () => {
    document.title = title;
    frame.remove();
  };
  frame.contentWindow!.addEventListener('afterprint', done, { once: true });
  document.title = name;
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
}

/** 给客户的报价单：打印或存成 PDF 发出去；要逐格核价的客户，另给一份 Excel。 */
export function QuotePaper({ item, digest, products, onClose }: { item: QuotationListItem; digest: string; /** 只用于哪几个产品，写名称。 */ products: readonly string[]; onClose: () => void }) {
  const { addToast } = useToast();
  const paper = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const same = digest === '' || digest === item.contentDigest;
  const { asked, view, grid, retry } = useCardWorkbook(item.planId, item.planVersion, item.contentDigest, same);
  const name = fileNameOf(item);
  const excel = async () => {
    setBusy(true);
    const file = await downloadQuotationWorkbook(item.quotationId, currentDisplayTimeZone());
    setBusy(false);
    if (file.kind !== 'file') {
      const why = file.kind === 'outcome' ? ((file.body as { conclusion?: string }).conclusion ?? '') : writeIssue(file as Parameters<typeof writeIssue>[0], [], {}, '下载');
      return addToast({ type: 'warning', title: '没有下载', message: why });
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file.blob);
    link.download = name + '.xlsx';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const missing = view?.unsupportedCount ?? 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-3">
        <Button variant="outline" size="sm" onClick={onClose}>
          <ArrowLeft aria-hidden className="mr-1 h-3.5 w-3.5" />
          返回
        </Button>
        <h1 className="type-title font-semibold text-idpxyz-textBright">报价单</h1>
        <span className="type-body text-idpxyz-breadcrumb">{item.void ? '已作废，只供留底，不要再发给客户' : '系统不会替你发给客户，印出来或存成 PDF 再发'}</span>
        <span className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={busy} title="每一格价格都在，列名是系统的字段名：客户要逐格核对，或导进自己的系统时用" onClick={() => void excel()}>
            <FileSpreadsheet aria-hidden className="mr-1 h-3.5 w-3.5" />
            {busy ? '正在下载…' : '下载 Excel'}
          </Button>
          <Button variant="default" size="sm" className={primaryActionClass} disabled={!view} onClick={() => paper.current && printPaper(paper.current, name)}>
            <Printer aria-hidden className="mr-1 h-3.5 w-3.5" />
            打印或存成 PDF
          </Button>
        </span>
      </div>
      {missing ? (
        <p role="status" className="shrink-0 border-b border-idpxyz-border px-6 py-2 type-body text-[color:var(--ds-status-warning-fg)]">
          有 {missing} 项收费这张纸上写不出来，请连同 Excel 一起发给客户。
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto bg-idpxyz-sidebar p-6">
        {view ? (
          <Paper ref={paper} {...{ item, view, grid, products }} />
        ) : (
          <p role={asked || !same ? 'alert' : 'status'} className="mx-auto max-w-prose py-16 text-center type-body text-idpxyz-text">
            {!same ? '这版价格的内容和报的时候不一样了，摆不出当时那一张。' : asked ? '这版价格的内容没有读到，报价单摆不出来；可以先下载 Excel。' : '正在读…'}
            {same && asked ? (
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

function Paper({ ref, item, view, grid, products }: { ref: React.Ref<HTMLElement>; item: QuotationListItem; view: PriceCardContentView; grid: ReturnType<typeof useCardWorkbook>['grid']; products: readonly string[] }) {
  const { startsAt, endsAt } = view.header.period;
  const base = grid ? view.feeItems.find((f) => f.kind === 'base') : undefined;
  const others = view.feeItems.filter((f) => f !== base);
  return (
    <article ref={ref} className="quote-paper" aria-label="给客户的报价单">
      <header>
        <h1>报价单</h1>
        <span className="qp-from">{item.legalEntityName}</span>
      </header>
      {item.void ? <p className="qp-void">已作废，不作为报价依据</p> : null}
      <dl>
        <dt>客户</dt>
        <dd>{item.counterpartyName}</dd>
        <dt>有效期</dt>
        <dd>{quotationValidityText(item.validFrom, item.validUntil)}</dd>
        <dt>报价日期</dt>
        <dd>{dayText(item.sentAt)}</dd>
        <dt>报价编号</dt>
        <dd>{item.quotationId}</dd>
        <dt>价格编号</dt>
        <dd>
          {item.planId} {item.planVersion}
        </dd>
        {startsAt ? (
          <>
            <dt>价格起止</dt>
            <dd>
              {dayText(startsAt)} 起{endsAt ? `，${untilText(endsAt)}` : ''}
            </dd>
          </>
        ) : null}
        {products.length ? (
          <>
            <dt>适用产品</dt>
            <dd>{products.join('、')}</dd>
          </>
        ) : null}
        {item.terms ? (
          <>
            <dt>附加条款</dt>
            <dd>{item.terms}</dd>
          </>
        ) : null}
      </dl>
      {base && grid ? (
        <section>
          <h2>{base.name}</h2>
          <p>{grid.note}</p>
          <table className="qp-grid">
            <thead>
              <tr>
                {grid.head.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.rows.map((row) => (
                <tr key={row[0]}>
                  {row.map((cell, i) => (
                    <td key={i}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {others.length ? (
        <section>
          <h2>{base ? '其他费用' : '费用'}</h2>
          <table>
            <thead>
              <tr>
                <th>费用</th>
                <th>怎么收</th>
                <th>什么时候收</th>
              </tr>
            </thead>
            <tbody>
              {others.map((fee) => (
                <tr key={fee.key}>
                  <th>{fee.name}</th>
                  <td>
                    {fee.kind === 'unsupported' ? '见随附的 Excel' : fee.how.map((line, i) => <p key={i}>{line}</p>)}
                  </td>
                  <td>
                    {[...fee.when, ...(fee.kind === 'unsupported' ? [] : fee.notes)].map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {view.weightRule || view.amountRounding ? (
        <section>
          <h2>计重和取整</h2>
          {view.weightRule ? <p>{view.weightRule}</p> : null}
          {view.amountRounding ? <p>{view.amountRounding}。</p> : null}
        </section>
      ) : null}
      {view.refusals.length ? (
        <section>
          <h2>不接收的情形</h2>
          {view.refusals.map((r) => (
            <p key={r.clause + r.when}>{r.when}时不接收。</p>
          ))}
        </section>
      ) : null}
      <footer>请在有效期内答复。</footer>
    </article>
  );
}
