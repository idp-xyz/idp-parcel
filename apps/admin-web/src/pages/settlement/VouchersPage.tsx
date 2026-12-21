import { useTabViewState } from '../../templates/workspace-view-state';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, ConfirmDialog, DropdownMenu, MenuItem, Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { ChevronDown } from 'lucide-react';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { LabeledField } from '../../components/FieldHelp';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { operatorLabel, operatorOfEvidence, type OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { voucherPostingDecision, voucherPreparationDecision } from '../operator-grants';
import { selectClass } from '../party/PublicationFormFields';
import { useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { voucherKindLabel } from './ledger-books';
import { formatMoney } from './money';
import { useFeeItemNames } from './use-fee-item-names';
import { ledgerBooksHash, useLedgerEntities } from './use-ledger-entities';
import {
  downloadVoucherFile,
  generateVouchers,
  listLedgerBooks,
  listVoucherBatches,
  listVoucherSources,
  listVouchers,
  moveVoucherBatch,
  previewVouchers,
  type VouchedSourceRecord,
  type VoucherBatchMove,
  type VoucherBatchRecord,
  type VoucherGapRecord,
  type VoucherPreviewResponseBody,
  type VoucherRecord,
} from './voucher-api';
import {
  batchName,
  earlierLeftBehind,
  entryTotals,
  firstNumberProblem,
  monthOf,
  pickedNumbers,
  voucherBatchEventLabels,
  voucherBatchMoveAnswer,
  voucherBatchStates,
  voucherGapAdvice,
  voucherGenerationAnswer,
  voucherNumberRange,
  voucherPreviewHold,
  voucherSourceKindLabels,
  voucherSourceText,
  vouchersMatching,
  vouchersTotal,
  type VoucherAnswer,
} from './vouchers';

// 「账务 → 记账凭证」（主责：财务）。照账套设置把一个月里还没出过凭证的结算事实编成凭证：先预览，缺科目、缺编码的逐条说去哪里补，
// 看过再生成全部或挑几张生成一批、下载、导进财务系统，导进去了登记已入账。一条事实只进一张没作废的凭证；导错了作废整批，来源放回去重出。
const info = moduleInfoById['vouchers'];

const inlineField = selectClass.replace('w-full ', '');
const headCell = 'py-1 pr-3 text-left font-normal text-idpxyz-textMuted';
const amountCell = 'py-1.5 pr-3 text-right font-mono tabular-nums';

export function VouchersPage() {
  useRefdataNames();
  const { entities, failed, entity, choose } = useLedgerEntities();
  const [tab, setTab] = useTabViewState('VouchersPage.tab', 'preview');
  const [batchesRevision, setBatchesRevision] = useState(0);
  const [said, setSaid] = useState<VoucherAnswer | null>(null);

  return (
    <div className="flex-1 overflow-auto bg-idpxyz-editor p-4">
      <div className="mx-auto flex max-w-6xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-1 flex-col gap-1">
            <h1 className="type-value font-medium text-idpxyz-textBright">{info.title}</h1>
            <p className="type-body text-idpxyz-textMuted">
              按月把已确认的客户费用、赔付、应付、追偿和收付款编成记账凭证，下载后导进用友、金蝶等财务系统。总账仍在财务系统里。
            </p>
          </div>
          {entities && entities.length > 0 ? (
            <select
              className={`${inlineField} w-72`}
              aria-label="公司主体"
              value={entity}
              onChange={(event) => {
                setSaid(null);
                choose(event.target.value);
              }}
            >
              <option value="">选公司主体</option>
              {entities.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          ) : null}
          {entity !== '' ? (
            <Button variant="outline" onClick={() => (window.location.hash = ledgerBooksHash(entity))}>
              账套设置
            </Button>
          ) : null}
        </div>
        {said ? (
          <p role="status" className={`type-body ${said.done ? 'text-idpxyz-text' : 'text-idpxyz-danger'}`}>
            {said.text}
          </p>
        ) : null}
        {entities === null ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : failed ? (
          <p className="type-body text-idpxyz-danger">公司主体这次没有读到；稍后重新打开这一页。</p>
        ) : entity === '' ? (
          <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
            {entities.length === 0 ? '还没有公司主体，先到「设置 › 公司主体」登记。' : '凭证按公司主体各出各的，先在右上角选一家。'}
          </p>
        ) : (
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="preview">出凭证</TabsTrigger>
              <TabsTrigger value="batches">已生成的批次</TabsTrigger>
            </TabsList>
            <TabsContent value="preview" className="pt-3">
              <PreviewView
                key={entity}
                entity={entity}
                revision={batchesRevision}
                onSaid={setSaid}
                onGenerated={() => {
                  setBatchesRevision((count) => count + 1);
                  setTab('batches');
                }}
              />
            </TabsContent>
            <TabsContent value="batches" className="pt-3">
              <BatchesView key={entity} entity={entity} revision={batchesRevision} onSaid={setSaid} onMoved={() => setBatchesRevision((count) => count + 1)} />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}

function PreviewView({
  entity,
  revision,
  onSaid,
  onGenerated,
}: {
  entity: string;
  revision: number;
  onSaid: (said: VoucherAnswer | null) => void;
  onGenerated: () => void;
}) {
  useChargeCodeCatalogue();
  useFeeItemNames();
  const mayPrepare = useMayMakeDecision(voucherPreparationDecision);
  const [period, setPeriod] = useState(() => monthOf(new Date()));
  const [firstNumber, setFirstNumber] = useState('');
  const [answer, setAnswer] = useState<ApiResult<VoucherPreviewResponseBody> | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);
  const numberProblem = firstNumberProblem(firstNumber);
  const read = useCallback(() => {
    if (period === '' || firstNumberProblem(firstNumber) !== null) return;
    const mine = ++turn.current;
    setAnswer(null);
    // 选的是这一份预览上的号，重新编了号就不再指着原来那几张。
    setPicked(new Set());
    void previewVouchers(entity, period, firstNumber.trim() === '' ? undefined : Number(firstNumber)).then((next) => {
      if (mine === turn.current) setAnswer(next);
    });
  }, [entity, period, firstNumber]);
  useEffect(() => {
    // 起始号是一个字一个字敲的，停下来再问。
    const timer = setTimeout(read, 300);
    return () => {
      clearTimeout(timer);
      turn.current += 1;
    };
  }, [read, revision]);

  const body = answer?.kind === 'outcome' ? answer.body : null;
  const hold = body ? voucherPreviewHold(body.outcome, period) : null;
  const all = body?.vouchers ?? [];
  const some = picked.size > 0 && picked.size < all.length;
  const chosen = some ? all.filter((voucher) => picked.has(voucher.number)) : all;
  const earlier = some ? earlierLeftBehind(all, picked) : null;
  const generate = async () => {
    if (!body?.digest || !body.firstNumber) return;
    setBusy(true);
    const vouchers = some ? { vouchers: chosen.map((voucher) => voucher.number) } : {};
    return generateVouchers({ legalEntity: entity, period, firstNumber: body.firstNumber, digest: body.digest, ...vouchers }).then((next) => {
      setBusy(false);
      setConfirming(false);
      const outcome = voucherGenerationAnswer(next, period, all.length - chosen.length);
      onSaid(outcome);
      if (outcome.done) {
        setFirstNumber('');
        onGenerated();
      } else if (outcome.stale) read();
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <LabeledField label="会计期间">
          <input
            type="month"
            className={inlineField}
            value={period}
            onChange={(event) => {
              onSaid(null);
              setPeriod(event.target.value);
            }}
          />
        </LabeledField>
        <LabeledField label="起始凭证号" help="留空时接着本系统上一批的号往后排。财务在这个月手工记过凭证的，填一个不会撞上的起始号。">
          <input
            className={`${inlineField} w-32`}
            inputMode="numeric"
            value={firstNumber}
            placeholder={body?.firstNumber ? String(body.firstNumber) : '自动'}
            onChange={(event) => setFirstNumber(event.target.value)}
          />
        </LabeledField>
        <Button variant="outline" onClick={read}>
          重新编一遍
        </Button>
        {numberProblem ? (
          <p role="alert" className="pb-1.5 type-body text-idpxyz-danger">
            {numberProblem}
          </p>
        ) : null}
      </div>
      {period === '' ? (
        <p className="type-body text-idpxyz-textMuted">选一个会计期间。</p>
      ) : answer === null ? (
        <p className="type-body text-idpxyz-textMuted">正在编…</p>
      ) : answer.kind === 'loginRequired' || answer.kind === 'notGranted' ? (
        <OperatorRefusalNote kind={answer.kind} what="预览记账凭证" />
      ) : !body ? (
        <p className="type-body text-idpxyz-danger">这次没有编出来；稍后点「重新编一遍」。</p>
      ) : hold !== null ? (
        <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
          {hold}
          {body.outcome === 'PERIOD_NOT_STARTED' ? null : (
            <a className="ml-2 text-idpxyz-accent hover:underline" href={ledgerBooksHash(entity)}>
              去账套设置
            </a>
          )}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded border border-idpxyz-border bg-idpxyz-bg p-3 type-body">
            <span className="text-idpxyz-text">
              可以出 <strong className="text-idpxyz-textBright">{body.vouchers.length}</strong> 张凭证，来自 {body.sources} 条业务，合计{' '}
              <span className="font-mono tabular-nums">{formatMoney(vouchersTotal(body.vouchers), body.bookCurrency ?? '')}</span>
            </span>
            {body.blocked > 0 ? <span className="text-idpxyz-danger">{body.blocked} 条缺东西，这次出不了</span> : null}
            {body.deferred > 0 ? <span className="text-idpxyz-textMuted">{body.deferred} 条在 {body.closing} 之后，留到以后出</span> : null}
            <span className="text-idpxyz-textMuted">算到 {body.closing}</span>
            {picked.size > 0 ? (
              <span className="text-idpxyz-accent">
                已选 {picked.size} 张，<span className="font-mono tabular-nums">{formatMoney(vouchersTotal(chosen), body.bookCurrency ?? '')}</span>
              </span>
            ) : null}
            <span className="ml-auto">
              {mayPrepare ? (
                <Button variant="default" className={primaryActionClass} disabled={body.vouchers.length === 0 || busy || numberProblem !== null} onClick={() => setConfirming(true)}>
                  {busy ? '生成中…' : some ? `生成选中的 ${chosen.length} 张` : `生成全部 ${all.length} 张`}
                </Button>
              ) : (
                <span className="text-idpxyz-textMuted">生成要持有「生成记账凭证」授予</span>
              )}
            </span>
          </div>
          <GapTable gaps={body.gaps} entity={entity} />
          {body.vouchers.length === 0 ? (
            <p className="type-body text-idpxyz-textMuted">{body.blocked > 0 ? '补齐上面缺的，凭证就编得出来。' : '这个月没有待出凭证的业务。'}</p>
          ) : (
            <PickingTable vouchers={body.vouchers} bookCurrency={body.bookCurrency ?? ''} firstNumber={body.firstNumber ?? 1} picked={picked} onPick={mayPrepare ? setPicked : undefined} />
          )}
        </>
      )}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="info"
        title={`生成 ${period} 的 ${chosen.length} 张凭证？`}
        message={`凭证号 ${voucherNumberRange(body?.firstNumber ?? 1, (body?.firstNumber ?? 1) + chosen.length - 1)}。${
          some ? `没选的 ${all.length - chosen.length} 张留着，以后可以再出。` : ''
        }${body && body.blocked > 0 ? `还有 ${body.blocked} 条缺东西的不在里面，补齐之后可以再出一批。` : ''}生成之后这些业务就算出过了；出错可以作废整批重出。`}
        extraContent={
          earlier ? (
            <p className={`type-body ${statusToneText.warning}`}>
              没选的里有日期更早的（{earlier}）。它以后再出，号在后、日期在前；财务系统开了「制单序时控制」的话会导不进去，最好这次一起选上。
            </p>
          ) : undefined
        }
        confirmLabel="生成"
        cancelLabel="再看看"
        onConfirm={generate}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

function GapTable({ gaps, entity }: { gaps: readonly VoucherGapRecord[]; entity: string }) {
  if (gaps.length === 0) return null;
  return (
    <section className="rounded border border-idpxyz-border bg-idpxyz-bg p-3" aria-label="缺的东西">
      <h2 className="type-body font-medium text-idpxyz-textBright">缺的东西</h2>
      <table className="w-full type-body">
        <thead>
          <tr>
            <th className={headCell}>缺什么</th>
            <th className={headCell}>怎么补</th>
            <th className={headCell}>影响</th>
          </tr>
        </thead>
        <tbody>
          {gaps.map((gap) => {
            const advice = voucherGapAdvice(gap);
            const href = advice.link?.href === '#/ledger-books' ? ledgerBooksHash(entity) : advice.link?.href;
            return (
              <tr key={`${gap.cause}/${gap.subject ?? ''}`} className="border-t border-idpxyz-border align-top">
                <td className="py-1.5 pr-3 text-idpxyz-text">{advice.title}</td>
                <td className="py-1.5 pr-3 text-idpxyz-textMuted">
                  {advice.how}
                  {href ? (
                    <a className="ml-2 whitespace-nowrap text-idpxyz-accent hover:underline" href={href}>
                      去{advice.link?.label}
                    </a>
                  ) : null}
                </td>
                <td className="whitespace-nowrap py-1.5 text-idpxyz-text" title={gap.samples.map(voucherSourceText).join('\n')}>
                  {gap.sources} 条，如 {voucherSourceText(gap.samples[0] ?? '')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** 预览里挑哪几张出。一张都不选就是全部；换筛选条件不丢已选的。 */
function PickingTable({
  vouchers,
  bookCurrency,
  firstNumber,
  picked,
  onPick,
}: {
  vouchers: readonly VoucherRecord[];
  bookCurrency: string;
  firstNumber: number;
  picked: ReadonlySet<number>;
  onPick?: (picked: ReadonlySet<number>) => void;
}) {
  const [kind, setKind] = useState('');
  const [words, setWords] = useState('');
  const kinds = [...new Set(vouchers.map((voucher) => voucher.kind))];
  const shown = vouchersMatching(vouchers, kind, words);
  return (
    <>
      {vouchers.length > 1 ? (
        <div className="flex flex-wrap items-center gap-3">
          <select className={inlineField} aria-label="凭证种类" value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="">全部种类（{vouchers.length}）</option>
            {kinds.map((value) => (
              <option key={value} value={value}>
                {voucherKindLabel(value)}（{vouchers.filter((voucher) => voucher.kind === value).length}）
              </option>
            ))}
          </select>
          <input className={`${inlineField} w-64`} aria-label="找凭证" placeholder="找往来单位、摘要" value={words} onChange={(event) => setWords(event.target.value)} />
          {onPick ? (
            <span className="type-body text-idpxyz-textMuted">
              只想先出几张，勾上它们再生成；不勾就是全部。
              {picked.size > 0 ? (
                <Button variant="ghost" size="sm" className="ml-1" onClick={() => onPick(new Set())}>
                  清掉选择
                </Button>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
      {shown.length === 0 ? (
        <p className="type-body text-idpxyz-textMuted">没有符合条件的凭证。</p>
      ) : (
        <VoucherTable
          vouchers={shown}
          bookCurrency={bookCurrency}
          picking={onPick && vouchers.length > 1 ? { picked, numbers: pickedNumbers(vouchers, picked, firstNumber), onPick } : undefined}
        />
      )}
    </>
  );
}

interface Picking {
  picked: ReadonlySet<number>;
  /** 选中的各张生成后的号。 */
  numbers: ReadonlyMap<number, number>;
  onPick: (picked: ReadonlySet<number>) => void;
}

/** 凭证一张一行，点开看分录；batch 在场时还能看这一张由哪些业务来的，picking 在场时可以勾选。 */
function VoucherTable({ vouchers, bookCurrency, batch, picking }: { vouchers: readonly VoucherRecord[]; bookCurrency: string; batch?: string; picking?: Picking }) {
  const [open, setOpen] = useState<number | null>(null);
  const pickedShown = picking ? vouchers.filter((voucher) => picking.picked.has(voucher.number)).length : 0;
  const pick = (numbers: readonly number[], on: boolean) => {
    const next = new Set(picking?.picked);
    for (const number of numbers) {
      if (on) next.add(number);
      else next.delete(number);
    }
    picking?.onPick(next);
  };
  return (
    <table className="w-full type-body">
      <thead>
        <tr>
          {picking ? (
            <th className="w-8 py-1 text-left">
              <input
                type="checkbox"
                aria-label="选中列出的全部凭证"
                checked={pickedShown === vouchers.length}
                ref={(box) => {
                  if (box) box.indeterminate = pickedShown > 0 && pickedShown < vouchers.length;
                }}
                onChange={(event) => pick(vouchers.map((voucher) => voucher.number), event.target.checked)}
              />
            </th>
          ) : null}
          <th className={`${headCell} w-16`}>凭证号</th>
          <th className={`${headCell} w-24`}>日期</th>
          <th className={`${headCell} w-20`}>种类</th>
          <th className={headCell}>摘要</th>
          <th className={headCell}>往来单位</th>
          <th className={`${headCell} text-right`}>原币</th>
          <th className={`${headCell} text-right`}>金额（{bookCurrency}）</th>
          <th className="w-24" />
        </tr>
      </thead>
      <tbody>
        {vouchers.map((voucher) => [
          <tr key={voucher.number} className="border-t border-idpxyz-border align-top">
            {picking ? (
              <td className="py-1.5">
                <input
                  type="checkbox"
                  aria-label={`选中凭证：${voucher.summary}`}
                  checked={picking.picked.has(voucher.number)}
                  onChange={(event) => pick([voucher.number], event.target.checked)}
                />
              </td>
            ) : null}
            <td className="py-1.5 pr-3 font-mono">{picking && picking.picked.size > 0 ? (picking.numbers.get(voucher.number) ?? '—') : voucher.number}</td>
            <td className="whitespace-nowrap py-1.5 pr-3">{voucher.date}</td>
            <td className="py-1.5 pr-3">{voucherKindLabel(voucher.kind)}</td>
            <td className="py-1.5 pr-3 text-idpxyz-textBright">{voucher.summary}</td>
            <td className="py-1.5 pr-3">
              {voucher.partyName || voucher.party}
              {voucher.partyCode ? <span className="block font-mono type-caption text-idpxyz-textMuted">{voucher.partyCode}</span> : null}
            </td>
            <td className={amountCell}>
              {voucher.currency === bookCurrency ? (
                '—'
              ) : (
                <>
                  {formatMoney(originalOf(voucher), voucher.currency)}
                  <span className="block type-caption text-idpxyz-textMuted">汇率 {voucher.rate}</span>
                </>
              )}
            </td>
            <td className={amountCell}>{formatMoney(voucher.bookMinor, '', bookCurrency)}</td>
            <td className="py-1 text-right">
              <Button variant="ghost" size="sm" aria-expanded={open === voucher.number} onClick={() => setOpen(open === voucher.number ? null : voucher.number)}>
                {open === voucher.number ? '收起' : '看分录'}
              </Button>
            </td>
          </tr>,
          open === voucher.number ? (
            <tr key={`${voucher.number}/entries`}>
              <td colSpan={picking ? 2 : 1} />
              <td colSpan={7} className="pb-3">
                <EntryTable voucher={voucher} bookCurrency={bookCurrency} />
                {batch ? <SourceList batch={batch} voucher={voucher} /> : <p className="mt-1 type-caption text-idpxyz-textMuted">由 {voucher.sources} 条业务合成。</p>}
              </td>
            </tr>
          ) : null,
        ])}
      </tbody>
    </table>
  );
}

function originalOf(voucher: VoucherRecord): string {
  return voucher.entries.reduce((total, entry) => (entry.debit ? total + BigInt(entry.originalMinor) : total), 0n).toString();
}

function EntryTable({ voucher, bookCurrency }: { voucher: VoucherRecord; bookCurrency: string }) {
  const totals = entryTotals(voucher.entries);
  const foreign = voucher.currency !== bookCurrency;
  return (
    <table className="w-full rounded border border-idpxyz-border bg-idpxyz-bg type-body">
      <thead>
        <tr>
          <th className={`${headCell} pl-3`}>科目</th>
          {foreign ? <th className={`${headCell} text-right`}>原币（{voucher.currency}）</th> : null}
          <th className={`${headCell} text-right`}>借方</th>
          <th className={`${headCell} text-right`}>贷方</th>
        </tr>
      </thead>
      <tbody>
        {voucher.entries.map((entry, index) => (
          <tr key={index} className="border-t border-idpxyz-border">
            <td className={`py-1 pr-3 ${entry.debit ? 'pl-3' : 'pl-8'}`}>
              <span className="font-mono">{entry.account}</span> {entry.accountName}
            </td>
            {foreign ? <td className={amountCell}>{formatMoney(entry.originalMinor, '', voucher.currency)}</td> : null}
            <td className={amountCell}>{entry.debit ? formatMoney(entry.bookMinor, '', bookCurrency) : ''}</td>
            <td className={amountCell}>{entry.debit ? '' : formatMoney(entry.bookMinor, '', bookCurrency)}</td>
          </tr>
        ))}
        <tr className="border-t border-idpxyz-border text-idpxyz-textMuted">
          <td className="py-1 pl-3" colSpan={foreign ? 2 : 1}>
            合计
          </td>
          <td className={amountCell}>{formatMoney(totals.debit, '', bookCurrency)}</td>
          <td className={amountCell}>{formatMoney(totals.credit, '', bookCurrency)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function SourceList({ batch, voucher }: { batch: string; voucher: VoucherRecord }) {
  const [answer, setAnswer] = useState<ApiResult<{ outcome: string; sources: VouchedSourceRecord[]; truncated: boolean }> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listVoucherSources(batch, voucher.number).then((next) => {
      if (!cancelled) setAnswer(next);
    });
    return () => {
      cancelled = true;
    };
  }, [batch, voucher.number]);
  if (answer === null) return <p className="mt-1 type-caption text-idpxyz-textMuted">正在读来源…</p>;
  if (answer.kind !== 'outcome') return <p className="mt-1 type-caption text-idpxyz-danger">来源这次没有读到。</p>;
  const { sources, truncated } = answer.body;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer type-body text-idpxyz-accent">由 {voucher.sources} 条业务合成</summary>
      <table className="mt-1 w-full type-body">
        <tbody>
          {sources.map((source) => (
            <tr key={source.key} className="border-t border-idpxyz-border">
              <td className="w-28 py-1 pr-3">{voucherSourceKindLabels[source.kind] ?? source.kind}</td>
              <td className="py-1 pr-3 font-mono">{source.document || source.key.slice(source.key.indexOf('/') + 1)}</td>
              <td className="w-28 py-1 pr-3">{source.date}</td>
              <td className={amountCell}>{formatMoney(source.amountMinor, source.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {truncated ? <p className="type-caption text-idpxyz-textMuted">只列前 {sources.length} 条。</p> : null}
    </details>
  );
}

function BatchesView({
  entity,
  revision,
  onSaid,
  onMoved,
}: {
  entity: string;
  revision: number;
  onSaid: (said: VoucherAnswer | null) => void;
  onMoved: () => void;
}) {
  const names = useOperatorNames();
  const mayPrepare = useMayMakeDecision(voucherPreparationDecision);
  const mayPost = useMayMakeDecision(voucherPostingDecision);
  const [answer, setAnswer] = useState<ApiResult<{ outcome: string; batches: VoucherBatchRecord[] }> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ move: VoucherBatchMove; batch: VoucherBatchRecord } | null>(null);
  const [layouts, setLayouts] = useState<string[]>([]);
  const load = useCallback(() => {
    void listVoucherBatches(entity).then(setAnswer);
    // 读不到账套时照默认版式下载，不挡。
    void listLedgerBooks().then((next) => {
      const book = next.kind === 'outcome' ? next.body.books.find((row) => row.legalEntity === entity) : undefined;
      setLayouts((book?.layouts ?? []).map((layout) => layout.name));
    });
  }, [entity]);
  useEffect(load, [load, revision]);
  const download = (batch: VoucherBatchRecord, layout: string) => {
    onSaid(null);
    void downloadVoucherFile(batch.batch, layout).then((next) => {
      if (next.kind !== 'file') {
        const gone = 'code' in next && next.code === 'VOUCHER_LAYOUT_NOT_FOUND';
        onSaid({ done: false, text: gone ? `账套设置里已经没有「${layout}」这套版式，重新选一套下载。` : '导入文件没有下载下来；稍后再试。' });
        if (gone) load();
        return;
      }
      const url = URL.createObjectURL(next.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = next.fileName;
      link.click();
      URL.revokeObjectURL(url);
    });
  };

  if (answer === null) return <p className="type-body text-idpxyz-textMuted">正在读取…</p>;
  if (answer.kind === 'loginRequired' || answer.kind === 'notGranted') return <OperatorRefusalNote kind={answer.kind} what="读凭证批次" />;
  if (answer.kind !== 'outcome') return <p className="type-body text-idpxyz-danger">批次这次没有读到；稍后再试。</p>;
  const { batches } = answer.body;
  if (batches.length === 0) return <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">还没有生成过凭证。</p>;
  return (
    <>
      <table className="w-full type-body">
        <thead>
          <tr>
            <th className={headCell}>批次</th>
            <th className={headCell}>凭证号</th>
            <th className={headCell}>凭证</th>
            <th className={`${headCell} text-right`}>金额</th>
            <th className={headCell}>状态</th>
            <th className={headCell}>最近经过</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {batches.map((batch) => {
            const state = voucherBatchStates[batch.state];
            return [
              <tr key={batch.batch} className="border-t border-idpxyz-border align-top">
                <td className="whitespace-nowrap py-1.5 pr-3 text-idpxyz-textBright">{batchName(batch)}</td>
                <td className="py-1.5 pr-3 font-mono">{voucherNumberRange(batch.firstNumber, batch.lastNumber)}</td>
                <td className="py-1.5 pr-3">
                  {batch.vouchers} 张，{batch.sources} 条业务
                </td>
                <td className={amountCell}>{formatMoney(batch.bookMinor, batch.bookCurrency)}</td>
                <td className="py-1.5 pr-3">
                  <StatusPill label={state?.label ?? batch.state} tone={state?.tone ?? 'muted'} />
                </td>
                <td className="py-1.5 pr-3">
                  <LastEvent batch={batch} names={names} />
                </td>
                <td className="whitespace-nowrap py-1 text-right">
                  <Button variant="ghost" size="sm" aria-expanded={open === batch.batch} onClick={() => setOpen(open === batch.batch ? null : batch.batch)}>
                    {open === batch.batch ? '收起' : '看凭证'}
                  </Button>
                  {layouts.length > 1 ? (
                    <DropdownMenu
                      align="right"
                      trigger={
                        <Button variant="ghost" size="sm">
                          下载
                          <ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      }
                    >
                      {layouts.map((layout, index) => (
                        <MenuItem key={layout} onSelect={() => download(batch, layout)}>
                          {layout}
                          {index === 0 ? '（默认）' : ''}
                        </MenuItem>
                      ))}
                    </DropdownMenu>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => download(batch, '')}>
                      下载
                    </Button>
                  )}
                  {mayPost && batch.state === 'GENERATED' ? (
                    <Button variant="ghost" size="sm" onClick={() => setMoving({ move: 'post', batch })}>
                      登记已入账
                    </Button>
                  ) : null}
                  {mayPost && batch.state === 'POSTED' ? (
                    <Button variant="ghost" size="sm" onClick={() => setMoving({ move: 'withdraw', batch })}>
                      撤回已入账
                    </Button>
                  ) : null}
                  {mayPrepare && batch.state === 'GENERATED' ? (
                    <Button variant="ghost" size="sm" onClick={() => setMoving({ move: 'void', batch })}>
                      作废
                    </Button>
                  ) : null}
                </td>
              </tr>,
              open === batch.batch ? (
                <tr key={`${batch.batch}/vouchers`}>
                  <td colSpan={7} className="pb-4 pl-4">
                    <BatchDetail batch={batch} names={names} />
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
      {moving ? (
        <MoveDialog
          key={`${moving.move}/${moving.batch.batch}`}
          {...moving}
          onClose={() => setMoving(null)}
          onAnswered={(said) => {
            setMoving(null);
            onSaid(said);
            if (said.done || said.stale) onMoved();
          }}
        />
      ) : null}
    </>
  );
}

function LastEvent({ batch, names }: { batch: VoucherBatchRecord; names: OperatorNames }) {
  const last = batch.events[batch.events.length - 1];
  if (!last) return null;
  return <EventText event={last} names={names} />;
}

function EventText({ event, names }: { event: VoucherBatchRecord['events'][number]; names: OperatorNames }) {
  return (
    <span className="text-idpxyz-text">
      {operatorLabel(operatorOfEvidence(event.operator), names)} {formatInstant(event.at)} {voucherBatchEventLabels[event.event] ?? event.event}
      {event.reason ? <span className="block type-caption text-idpxyz-textMuted">{event.reason}</span> : null}
    </span>
  );
}

function BatchDetail({ batch, names }: { batch: VoucherBatchRecord; names: OperatorNames }) {
  const [answer, setAnswer] = useState<ApiResult<{ outcome: string; batch: VoucherBatchRecord; vouchers: VoucherRecord[] }> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listVouchers(batch.batch).then((next) => {
      if (!cancelled) setAnswer(next);
    });
    return () => {
      cancelled = true;
    };
  }, [batch.batch]);
  return (
    <div className="flex flex-col gap-2">
      {batch.events.length > 1 ? (
        <ul className="type-body">
          {batch.events.map((event) => (
            <li key={`${event.event}/${event.at}`}>
              <EventText event={event} names={names} />
            </li>
          ))}
        </ul>
      ) : null}
      {answer === null ? (
        <p className="type-body text-idpxyz-textMuted">正在读凭证…</p>
      ) : answer.kind !== 'outcome' ? (
        <p className="type-body text-idpxyz-danger">这一批的凭证这次没有读到。</p>
      ) : (
        <VoucherTable vouchers={answer.body.vouchers} bookCurrency={batch.bookCurrency} batch={batch.batch} />
      )}
    </div>
  );
}

const moveWords: Record<VoucherBatchMove, { title: string; message: string; confirm: string; reason: string }> = {
  post: {
    title: '登记已入账',
    message: '确认这一批已经导进财务系统、并且审核入账了。登记之后不能直接作废，要先撤回。',
    confirm: '已入账',
    reason: '',
  },
  withdraw: {
    title: '撤回已入账',
    message: '财务系统里这一批已经删掉或冲销了，才撤回。撤回之后可以作废重出。',
    confirm: '撤回',
    reason: '撤回原因',
  },
  void: {
    title: '作废这一批',
    message: '里面的业务会放回去，可以重新出凭证。已经导进财务系统的，先在那边删掉，否则会重复记账。',
    confirm: '作废',
    reason: '作废原因',
  },
};

function MoveDialog({
  move,
  batch,
  onClose,
  onAnswered,
}: {
  move: VoucherBatchMove;
  batch: VoucherBatchRecord;
  onClose: () => void;
  onAnswered: (said: VoucherAnswer) => void;
}) {
  const words = moveWords[move];
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  return (
    <ConfirmDialog
      renderFooter={confirmDialogFooter}
      open
      tone={move === 'post' ? 'info' : 'danger'}
      title={`${words.title}：${batchName(batch)}`}
      message={words.message}
      extraContent={
        words.reason ? (
          <LabeledField label={words.reason} required>
            <input className={selectClass} value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} />
            {missing && reason.trim() === '' ? <p className="mt-1 type-body text-idpxyz-danger">写一句原因，留在这一批的经过里</p> : null}
          </LabeledField>
        ) : undefined
      }
      confirmLabel={words.confirm}
      cancelLabel="不办"
      onConfirm={async () => {
        if (words.reason && reason.trim() === '') {
          setMissing(true);
          return;
        }
        onAnswered(voucherBatchMoveAnswer(move, batch, await moveVoucherBatch(move, batch.batch, reason.trim())));
      }}
      onCancel={onClose}
    />
  );
}
