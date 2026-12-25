import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Coins, Copy, Eye } from 'lucide-react';
import { Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchColumn, type WorkbenchHeadParts, type WorkbenchSort } from '../../templates';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { ApiResult } from '../catalogue-api';
import { Frame, Part } from '../customs/CustomsSheets';
import { Small } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { bookOf, type BookMenuRow, type BookProps } from '../operations/book';
import { Quiet, Standing, TwoLines } from '../operations/node-ops-parts';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head } from '../operations/TransportSheets';
import { useTransportNames, type TransportNames } from '../operations/use-transport-names';
import { seesNoCustomer } from '../operator-grants';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { useNameDirectory } from '../party/RefLink';
import { SupplyMenu, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import { formatMoney } from '../settlement/money';
import { technicalRows } from '../settlement/ops-ui';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { useHeldGrants } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { listCodSubledgers, type CodSubledgerRecord } from './api';
import { collectedOf, collectionPage, collectionPlaceOf, differenceText, ledgerKey, ledgerOf, positions, searchOf, settledHash, standingOf } from './collection-words';

// 代收货款页：每本代收账的钱压在哪一处。只看不记，开账与记账都在后台办。

const info = moduleInfoById[collectionPage];
const endpoint = 'GET /collection-subledgers';
const hint = '搜客户、代收渠道、币种…';
const { usePage, Book } = bookOf({ page: collectionPage, prefix: 'collection', endpoint });

// ── 列表 ──

/** 币种另有一列，各格只写数。 */
const Money = ({ amount, currency }: { amount: string; currency: string }) => (amount === '0' ? <Quiet>0</Quiet> : <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{formatMoney(amount, '', currency)}</span>);
function LedgersTable({ names, ...table }: BookProps & { names: TransportNames }) {
  const customers = useCustomerNames();
  const { parties, legalEntities } = useNameDirectory();
  const [sort, setSort] = useTabViewState<WorkbenchSort>('collection.sort', { key: 'customer', dir: 1 });
  const page = usePage('ledgers', { ...searchOf(useSettledKeyword(table.search), customers, legalEntities, parties), sort: `${sort.dir === 1 ? '' : '-'}customer` }, listCodSubledgers, (body) => body.subledgers, 'collection');
  const amountOf = (at: keyof CodSubledgerRecord['balances'], minListWidth?: number): WorkbenchColumn<CodSubledgerRecord> => {
    const { label, note } = positions.find((each) => each.at === at)!;
    return { key: at, header: <span title={note}>{label}</span>, right: true, minListWidth, render: (row) => <Money amount={row.balances[at]} currency={row.currency} /> };
  };
  const columns: WorkbenchColumn<CodSubledgerRecord>[] = [
    { key: 'customer', header: '客户', sortKey: 'customer', render: (row) => <TwoLines first={<span className="text-idpxyz-textBright">{names.customer(row.customer)}</span>} second={names.who(row.legalEntity)} /> },
    { key: 'channel', header: '代收渠道', minListWidth: 560, render: (row) => <span className="line-clamp-2 max-w-[14rem] break-words">{names.who(row.channel)}</span> },
    { key: 'currency', header: '币种', render: (row) => row.currency },
    { key: 'standing', header: '钱压在哪', render: (row) => <Standing {...standingOf(row)} /> },
    amountOf('inTransitAtChannel', 860),
    amountOf('awaitingAllocation', 940),
    amountOf('payableToCustomer', 700),
    amountOf('remitted', 1020),
    // 平时没有差异，不为它空出一列。
    ...(page.rows.some(differenceText) ? [{ key: 'difference', header: '短款、溢款', minListWidth: 1120, render: (row: CodSubledgerRecord) => <span className="whitespace-nowrap">{differenceText(row)}</span> }] : []),
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={hint}
      keyOf={ledgerKey}
      columns={columns}
      sort={sort}
      onSort={setSort}
      noMatch="没有匹配的代收账"
      empty={{ title: '还没有代收货款', text: '客户开通代收货款、系统管理员在后台开好代收账以后，每本账的钱压在哪一处都列在这里。这里只看，开账与记账都在后台办。' }}
      menuOf={(row) => ({
        copies: [
          { label: '客户账户', value: row.customer },
          { label: '渠道编号', value: row.channel },
        ],
        steps: [],
      })}
    />
  );
}

// ── 右栏 ──

async function loadLedger(key: string): Promise<ApiResult<CodSubledgerRecord | null>> {
  const ledger = ledgerOf(key);
  if (!ledger) return { kind: 'outcome', status: 200, body: null };
  const answer = await listCodSubledgers({ filters: { customer: [ledger.customer], channel: [ledger.channel] }, pageSize: 200 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.subledgers.find((each) => ledgerKey(each) === key) ?? null } : answer;
}
function LedgerSheet({ id, names, onClose }: { id: string; names: TransportNames; onClose: () => void }) {
  const { answer, retry } = useAnswer(['collection', 'ledger', id], () => loadLedger(id));
  const row = answer?.kind === 'outcome' ? answer.body : null;
  if (!row) return <SheetWaiting page={collectionPage} endpoint={endpoint} icon={Coins} id="代收账" answer={answer} retry={retry} gone="没有这本代收账，或者这个客户不在你能看到的范围里。" onClose={onClose} />;
  const { pill, note } = standingOf(row);
  const minute = (at: string) => formatInstant(at, { precision: 'minute' });
  return (
    <Frame icon={Coins} title={`${names.customer(row.customer)}，${row.currency}`} intro={`由 ${names.who(row.channel)} 代收`} actions={[]} onClose={onClose}>
      <Head pill={pill}>{note}</Head>
      <Part title="钱在哪">
        <ul aria-label="钱在哪" className="space-y-2.5">
          {positions
            .filter(({ at, always }) => always || row.balances[at] !== '0')
            .map(({ at, label, note: why }) => (
              <li key={at}>
                <span className="flex items-start justify-between gap-3 text-idpxyz-textBright">
                  <span>{label}</span>
                  <span className="whitespace-nowrap font-mono tabular-nums">{formatMoney(row.balances[at], row.currency)}</span>
                </span>
                <Small>{why}</Small>
              </li>
            ))}
        </ul>
        <p className="text-idpxyz-textBright">{`一共代收 ${formatMoney(collectedOf(row), row.currency)}`}</p>
      </Part>
      <Part title="回汇批次">
        {row.remittanceBatches.length ? (
          <>
            <ul aria-label="回汇批次" className="space-y-2.5">
              {row.remittanceBatches.map((batch) => (
                <li key={batch.batch}>
                  <span className="flex items-start justify-between gap-3">
                    <span className="break-all font-mono text-idpxyz-textBright">{batch.batch}</span>
                    <StatusPill code={batch.state} />
                  </span>
                  <Small>{`归集到 ${minute(batch.collectedThrough)}，${minute(batch.formedAt)} 形成的`}</Small>
                </li>
              ))}
            </ul>
            {row.remittanceBatches.some(({ state }) => state === 'HANDED_FOR_PAYMENT') ? <p className="text-idpxyz-breadcrumb">「已交付汇付」是交出去请付款了，不等于客户已经收到。</p> : null}
            {row.remittanceBatches.some(({ state }) => state === 'COLLECTED') ? <p className="text-idpxyz-breadcrumb">「已归集」的还没交出去请付款，钱还在我们手里。</p> : null}
          </>
        ) : (
          <p>还没有回汇批次。</p>
        )}
      </Part>
      <Part title="哪一本账">
        <Facts
          rows={[
            ['客户', names.customer(row.customer)],
            ['客户账户', <span key="account" className="break-all font-mono">{row.customer}</span>],
            ['我方公司', names.who(row.legalEntity)],
            ['代收渠道', names.who(row.channel)],
            ['代收依据', <span key="basis" className="break-all font-mono">{row.custodyBasis}</span>],
            ['开账时间', minute(row.openedAt)],
            ['记过账', row.postingCount ? `${row.postingCount} 笔` : '还没有'],
          ]}
        />
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '公司主体', value: row.legalEntity },
          { label: '代收渠道', value: row.channel },
        ])}
      />
    </Frame>
  );
}

// ── 页面 ──

export function CodLedgerPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  // 金额照币种目录的小数位写：目录读回来时重画一次。
  useRefdataNames();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [picked, setPicked] = useTabViewState<string | null>('collection.picked', null, false);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  const settle = () => {
    if (ownHash()) window.history.replaceState(window.history.state, '', settledHash(window.location.hash));
    noted.current();
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(() => {
    const hash = ownHash();
    if (!hash) return;
    setLanding((now) => now + 1);
    setPicked(collectionPlaceOf(hash).open || null);
    settle();
  });
  useEffect(() => {
    const { open } = collectionPlaceOf(ownHash());
    if (open) setPicked(open);
    settle();
  }, []);

  const pane = useSidePane('collection.split.layout', { open: !!picked, min: 420 });
  useSheetKeys({ sheet: !!picked, blocked: !!menu || helping, onClose: () => setPicked(null), onHelp: () => setHelping(true) });
  const onMenu = (event: MouseEvent, { id, copies }: BookMenuRow) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      label: '可以做的事',
      entries: [{ icon: Eye, label: '看详情', hint: 'Enter', run: () => setPicked(id) }, ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) }))],
    });
  };
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {extra}
    </ListBar>
  );

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead
          title={info.title}
          hint={info.summary}
          search={{ ref: searchRef, value: search, label: '检索', title: '客户、我方公司、代收渠道的名称或编号，币种，代收依据都行', placeholder: hint, onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => invalidateAnswers(['collection']), busy: false }}
        />
        <WorkspaceBody pane={pane} label="详情" refreshing={false} side={picked ? <LedgerSheet key={picked} id={picked} names={names} onClose={() => setPicked(null)} /> : null}>
          <LedgersTable key={landing} names={names} search={search} onSearch={setSearch} picked={picked} onPick={setPicked} aside={!!picked} blind={seesNoCustomer(held)} head={bar} onMenu={onMenu} />
        </WorkspaceBody>
      </div>
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键">
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['换上一行、下一行', '↑ ↓'],
                ['检索', '/'],
                ['更多操作', '右键'],
                ['关闭右栏', 'Esc'],
              ]}
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
