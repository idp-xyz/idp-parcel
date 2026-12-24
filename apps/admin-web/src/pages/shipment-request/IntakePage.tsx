import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleHelp, Copy } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { invalidateAnswers, loaderKey, useAnswer } from '../../query/answers';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, zoneLabel } from '../moment';
import { mayActForCustomer } from '../operator-grants';
import { partyAnswersDomain } from '../party/party-writes';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { inputClass, KeyTable, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { registrationGroup, useUnsavedGuard } from '../party/unsaved-guard';
import { everyAccount } from '../party/use-party-network';
import { useLeaveGuard, WorkspaceHead } from '../party/WorkspaceFrame';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { useHeldGrants } from '../use-operator-grants';
import { findShipmentRequestView, findShipmentRequestViewsByIds, listShipmentRequestViews, submitShipmentRequest, type AddressPlaceRecord } from './api';
import { EntryGrid, type GridColumn } from './EntryGrid';
import { contentCategoryOptions, emptyGoodsLine } from './goods-form';
import { intakeResultOf, recordedStanding, sameReference, type Recorded } from './intake-answer';
import { emptyIntake, emptyPiece, freshLine, freshPiece, goodsColumns, intakeDraft, intakeLike, intakeProblems, likeFirst, mayPack, nextIntake, numbered, partyOf, pieceColumns, withCustomer, withReference, type GoodsKey, type IntakeForm, type PartyForm, type PieceForm, type Problems } from './intake-form';
import { IntakeParty } from './IntakeParty';
import { originalHint } from './on-behalf';
import { packedTotal, packingFilled, withoutBlankGoodsLines, withoutPackingBox, withoutPackingLine } from './packing-form';
import { PackingMatrixEditor } from './PackingMatrixEditor';
import { shipmentDisplayNoOf } from './ref-no';
import { ServiceProductField } from './ServiceProductField';
import { intakeHash, shipmentHash } from './shipment-address';

// 新建运单（UC-PS-001）：照客户的指令原件替客户录一票（dox/decisions.md「运单代录」）。送收件人与送平台仓同一张表单。
// 客服多半一票接一票地录：录好一票就地清空接着录，客户、寄件人、产品与单位留着，刚录的几票列在上面看受理了没有。

const weightUnits = ['KG', 'LB', 'G', 'OZ'];
const sizeUnits = ['CM', 'IN'];
const recentKept = 5;

const pieceLook: Record<keyof PieceForm, Pick<GridColumn<keyof PieceForm>, 'label' | 'width' | 'must' | 'mono'>> = {
  number: { label: '客户包裹号', width: 200, must: true, mono: true },
  boxLabel: { label: '平台箱标号', width: 200, mono: true },
  weight: { label: '毛重', width: 90, must: true },
  length: { label: '长', width: 80 },
  width: { label: '宽', width: 80 },
  height: { label: '高', width: 80 },
  notes: { label: '备注', width: 200 },
};
const goodsLook: Record<GoodsKey, Pick<GridColumn<GoodsKey>, 'label' | 'width' | 'mono'>> = {
  descriptionZh: { label: '中文品名', width: 170 },
  descriptionEn: { label: '英文品名', width: 170 },
  quantity: { label: '数量', width: 80 },
  unit: { label: '单位', width: 70 },
  unitValue: { label: '单价', width: 90 },
  lineValue: { label: '总价', width: 90 },
  netWeight: { label: '净重', width: 80 },
  originCountry: { label: '原产国', width: 80 },
  exportCode: { label: '出口编码', width: 120, mono: true },
  importCode: { label: '进口编码', width: 120, mono: true },
  sku: { label: 'SKU', width: 130, mono: true },
  orderPlatform: { label: '销售平台', width: 110 },
  orderNumber: { label: '订单号', width: 130, mono: true },
  orderLine: { label: '订单行', width: 80 },
};
/** 平常只摆这几列；货主自己的编码与平台订单要时再展开，填过的一直摆着。 */
const moreGoods: readonly GoodsKey[] = ['sku', 'orderPlatform', 'orderNumber', 'orderLine'];

const Units = ({ label, value, options, onChange }: { label: string; value: string; options: readonly string[]; onChange: (value: string) => void }) => (
  <label className="flex items-center gap-1.5 type-body text-idpxyz-breadcrumb">
    {label}
    <select className={inputClass + ' !w-auto'} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {(options.includes(value) ? options : [value, ...options]).map((unit) => (
        <option key={unit}>{unit}</option>
      ))}
    </select>
  </label>
);

const Block = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section aria-label={title} className="border-t border-idpxyz-border pt-5">
    <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
      <h2 className="type-section font-semibold text-idpxyz-textBright">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

/** 这个客户最近一票的寄件地址：同一家发货多半是同一个仓。 */
async function lastSender(customer: string): Promise<ApiResult<AddressPlaceRecord | null>> {
  const listed = await listShipmentRequestViews({ filters: { customerAccountId: [customer] }, pageSize: 20 });
  if (listed.kind !== 'outcome') return listed;
  const [latest] = listed.body.requests;
  if (!latest) return { kind: 'outcome', status: 200, body: null };
  const found = await findShipmentRequestView(latest.shipmentRequestId);
  return found.kind === 'outcome' ? { kind: 'outcome', status: 200, body: found.body.request.origin ?? null } : found;
}

function useRecent() {
  const [recent, setRecent] = useTabViewState<Recorded[]>('shipment-intake:recent', [], false);
  const ids = recent.map((each) => each.id);
  const { answer, retry } = useAnswer(['shipment-request', 'just-recorded', ...ids], () => findShipmentRequestViewsByIds(ids), { enabled: ids.length > 0 });
  const rows = answer?.kind === 'outcome' ? answer.body.requests : [];
  const standings = recent.map((each) => recordedStanding(rows.find((row) => row.shipmentRequestId === each.id)));
  const going = standings.some((each) => each.going);
  // 受理是提交以后才判的，几秒到半分钟：隔几秒看一次，看满两分钟就不再问。
  const [asked, setAsked] = useState(0);
  useEffect(() => setAsked(0), [ids.join()]);
  useEffect(() => {
    if (!going || !ids.length || asked >= 40) return;
    const timer = window.setTimeout(() => {
      setAsked((n) => n + 1);
      retry();
    }, 3_000);
    return () => window.clearTimeout(timer);
  }, [going, asked, ids.join()]);
  return { recent, standings, add: (made: Recorded) => setRecent((now) => [made, ...now.filter((each) => each.id !== made.id)].slice(0, recentKept)) };
}

export function IntakePage() {
  const { addToast } = useToast();
  const held = useHeldGrants();
  // 录完一票留给下一票的客户、寄件人与单位：离开一阵再回来还在。
  const [kept, setKept] = useTabViewState<IntakeForm>('shipment-intake:kept', emptyIntake, false);
  const [form, setForm] = useState(kept);
  // 清空以后留着的那几格不算没提交的内容。
  const [baseline, setBaseline] = useState(kept);
  // 从上一票或旧票带过来的样子：换了客户、粘进来整张单子时，没动过的那些要让开。
  const [carried, setCarried] = useState(kept);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState<ReactNode>(null);
  const [from, setFrom] = useState('');
  const [helping, setHelping] = useState(false);
  const [serial, setSerial] = useState(0);
  const [allGoods, setAllGoods] = useState(false);
  const body = useRef<HTMLFormElement>(null);
  const recent = useRecent();
  const guard = useLeaveGuard(() => undefined);

  // 只切了「收件人／平台仓」、什么都没填的，离开不用问。
  const unsaved = busy || JSON.stringify({ ...form, toWarehouse: false }) !== JSON.stringify({ ...baseline, toWarehouse: false });
  useUnsavedGuard(registrationGroup('shipment-intake'), unsaved);
  useEffect(() => guard.onDirty(unsaved, busy), [unsaved, busy]);

  const change = (patch: Partial<IntakeForm>) => setForm((now) => ({ ...now, ...patch }));
  const start = (next: IntakeForm, why = '') => {
    setForm(next);
    setBaseline(next);
    setCarried(next);
    setTried(false);
    setAlarm(null);
    setFrom(why);
    setSerial((n) => n + 1);
    setAllGoods(false);
  };
  const point = (selector: string) =>
    window.setTimeout(() => {
      const found = [...(body.current?.querySelectorAll<HTMLElement>(selector) ?? [])].find((each) => each.offsetParent !== null);
      const field = found?.matches('input,select,textarea,button') ? found : found?.querySelector<HTMLElement>('input,select,textarea,button');
      (field ?? found)?.scrollIntoView({ block: 'center' });
      field?.focus({ preventScroll: true });
    });

  const like = async (id: string) => {
    const answer = await findShipmentRequestView(id);
    if (answer.kind !== 'outcome') {
      addToast({ type: 'warning', title: '那一票没有读到', message: '没带出来，表单还是原来的样子。可以再试一次，或者直接填。' });
      return;
    }
    const view = answer.body.request;
    const { form: next, lost } = intakeLike(view);
    start(next, `照运单 ${shipmentDisplayNoOf(view)} 带出来的：单号、包裹号和原件换成这一票的，货物核对一遍。${lost.length ? `${lost.join('；')}，没带出来，请补上` : ''}`);
    // 整票是带出来的，丢了要重带一遍：离开前照样问。
    setBaseline(emptyIntake);
    point('[data-field="reference"]');
  };

  // 别处带过来的：照哪一票再录、直接录送平台仓的。认下以后地址收回平时的样子，切标签回来不再带一次。
  const ownHash = useOwnHash();
  const arrive = () => {
    const hash = ownHash();
    const id = hashQueryValue(hash, 'like');
    const toWarehouse = hashQueryValue(hash, 'to') === 'warehouse';
    if (!id && !toWarehouse) return;
    window.history.replaceState(window.history.state, '', intakeHash());
    note();
    if (id) guard.leave(() => void like(id));
    else change({ toWarehouse: true });
  };
  const note = useAddressArrival(arrive);
  useEffect(arrive, []);

  const accounts = useAnswer(loaderKey(partyAnswersDomain, everyAccount), everyAccount).answer;
  const open = accounts?.kind === 'outcome' ? accounts.body.filter((account) => account.status !== 'DEACTIVATED') : [];
  const visible = open.filter((account) => mayActForCustomer(held, account.accountId));
  const customers = visible.map((account) => ({ value: account.accountId, label: account.customerPartyNameKnown && account.customerPartyName ? `${account.customerPartyName}（${account.accountId}）` : account.accountId }));
  // 只有一个客户的直接选上。
  const only = customers.length === 1 ? customers[0].value : '';
  useEffect(() => {
    if (only && !form.customer) {
      change({ customer: only });
      setBaseline((now) => ({ ...now, customer: only }));
    }
  }, [only]);
  const cleared = { ...emptyIntake, customer: only };

  // 同一个客户单号录过没有：提交了才说就白填一遍。
  const term = useSettledKeyword(form.reference.trim());
  const same = useAnswer(['shipment-request', 'same-reference', form.customer, term], () => listShipmentRequestViews({ filters: { customerAccountId: [form.customer] }, q: term, pageSize: 20 }), { enabled: !!form.customer && !!term && term.length <= 100 }).answer;
  const taken = same?.kind === 'outcome' && term === form.reference.trim() ? sameReference(same.body.requests, form.customer, term) : null;
  const withdrawn = !!taken && !taken.doubles && taken.row.state === 'WITHDRAWN';

  const blankSender = JSON.stringify(form.sender) === JSON.stringify(emptyIntake.sender);
  const before = useAnswer(['shipment-request', 'last-sender', form.customer], () => lastSender(form.customer), { enabled: !!form.customer && blankSender }).answer;
  const lastPlace = before?.kind === 'outcome' && blankSender ? before.body : null;

  const zone = currentDisplayTimeZone();
  const found = useMemo(() => intakeProblems(form, zone), [form, zone]);
  const problems: Problems = tried ? found : {};
  const left = Object.keys(found).length;

  const submit = async () => {
    if (busy) return;
    // 先收掉空行：服务端的行号只数填了的行，收掉以后屏上第几行和装箱指的才是同一行。
    const compact = withoutBlankGoodsLines(form.goods, form.packing);
    const next = { ...form, goods: compact.lines, packing: compact.matrix };
    setForm(next);
    setTried(true);
    setAlarm(null);
    if (Object.keys(intakeProblems(next, zone)).length) return point('[data-wrong]');
    // 撤回过的那一票占着这个单号，再交只会答回那一票，不会建出新的。
    if (withdrawn) return setAlarm('这个客户单号的那一票已经撤回了，再录要换一个单号');
    setBusy(true);
    const reference = next.reference.trim();
    const result = intakeResultOf(await submitShipmentRequest(intakeDraft(next, zone)), reference);
    setBusy(false);
    if (result.kind === 'recorded') {
      recent.add(result.made);
      addToast({ type: 'success', title: result.before ? '这一票录过了' : '录好了', message: result.said, duration: 6_000 });
      start(nextIntake(next));
      setKept(nextIntake(next));
      point('[data-field="reference"]');
      return;
    }
    // 没等到答复的那一次可能已经录上：重读一遍，录上了的会在客户单号底下点出来。
    invalidateAnswers(['shipment-request']);
    setAlarm(result.kind === 'taken' ? '这个客户单号已经录过一票，内容和现在填的不一样，没有录上。要改那一票，到它上面点「补充资料」；确实是另一票，换个单号' : result.said);
  };

  const slot = (field: 'reference' | 'original' | 'platform' | 'shipmentId' | 'referenceId', label: string, extra: { must?: boolean; placeholder?: string; mono?: boolean; children?: ReactNode } = {}) => (
    <Slot label={label} must={extra.must} issue={problems[field]}>
      <input
        className={`${inputClass} ${extra.mono ? 'font-mono' : ''}`}
        data-field={field}
        autoComplete="off"
        value={form[field]}
        placeholder={extra.placeholder}
        data-wrong={problems[field] ? '' : undefined}
        onChange={(e) => (field === 'reference' ? setForm((now) => withReference(now, e.target.value)) : change({ [field]: e.target.value }))}
      />
      {extra.children}
    </Slot>
  );
  const party = (side: 'sender' | 'recipient') => (patch: Partial<PartyForm>) => setForm((now) => ({ ...now, [side]: { ...now[side], ...patch } }));

  const boxWord = form.toWarehouse ? '箱' : '件';
  const pieceGrid = useMemo(() => pieceColumns.filter(({ key }) => form.toWarehouse || key !== 'boxLabel').map((column) => ({ ...column, ...pieceLook[column.key], ...(column.key === 'weight' ? { label: `毛重（${form.weightUnit}）` } : {}) })), [form.toWarehouse, form.weightUnit]);
  const wide = allGoods || form.goods.some((line) => moreGoods.some((key) => line[key].trim()));
  const goodsGrid = useMemo(() => goodsColumns.filter(({ key }) => wide || !moreGoods.includes(key)).map((column) => ({ ...column, ...goodsLook[column.key] })), [wide]);
  const weight = packedTotal(form.pieces.map((piece) => piece.weight));
  const value = packedTotal(form.goods.map((line) => line.lineValue));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHead title="新建运单" hint="照客户的指令替客户录一票。提交以后系统判断能不能受理" search={null} onHelp={() => setHelping(true)} refresh={{
          run: () => {
            invalidateAnswers([partyAnswersDomain]);
            invalidateAnswers(['shipment-request']);
          },
          busy: false,
        }}>
        <Button type="button" variant="ghost" size="sm" disabled={busy || JSON.stringify(form) === JSON.stringify(cleared)}
          onClick={() =>
            guard.leave(() => {
              start(cleared);
              setKept(emptyIntake);
            })
          }
        >
          清空重填
        </Button>
      </WorkspaceHead>
      {recent.recent.length ? (
        <div role="group" aria-label="刚录的" className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1.5 border-b border-idpxyz-border px-6 py-2 type-body">
          <span className="text-idpxyz-breadcrumb">刚录的</span>
          {recent.recent.map((each, at) => (
            <span key={each.id} className="inline-flex items-center gap-2">
              <a href={shipmentHash(each.id)} className={linkClass + ' font-mono'} title={`客户单号 ${each.reference}`}>
                {each.number}
              </a>
              {recent.standings[at].text ? <StatusPill label={recent.standings[at].text} tone={recent.standings[at].tone} /> : null}
              <button type="button" className={linkClass} title={`照 ${each.number} 再录一票`} aria-label={`照 ${each.number} 再录一票`} onClick={() => guard.leave(() => void like(each.id))}>
                <Copy aria-hidden className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <form
          ref={body}
          id="shipment-intake"
          className="mx-auto max-w-[1240px] px-6 py-5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.defaultPrevented) return;
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              void submit();
            } else if ((e.target as HTMLElement).tagName === 'INPUT') e.preventDefault(); // 一格里回车不该把整票交出去。
          }}
        >
          <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
            {from ? (
              <p role="status" className="type-body text-idpxyz-text">
                {from}
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-x-3 gap-y-3 xl:grid-cols-4">
              <Slot as="div" label="客户" must issue={problems.customer}>
                {accounts && accounts.kind !== 'outcome' ? (
                  <>
                    <input className={inputClass + ' font-mono'} aria-label="客户" value={form.customer} data-wrong={problems.customer ? '' : undefined} onChange={(e) => setForm((now) => withCustomer(now, carried, e.target.value))} />
                    <Hint>客户名册没有读到，先填客户账户编码</Hint>
                  </>
                ) : (
                  <div data-wrong={problems.customer ? '' : undefined}>
                    <SearchableSelect ariaLabel="客户" options={customers} value={form.customer} disabled={!accounts} emptyLabel={accounts ? '选客户' : '正在读客户…'} onChange={(customer) => setForm((now) => withCustomer(now, carried, customer))} />
                    {accounts && open.length > 0 && !visible.length ? <Hint>你还看不到哪家客户，录不了单。请管理员在「操作者与授予」的「数据可见范围」里加上</Hint> : null}
                    {accounts && !open.length ? (
                      <Hint>
                        还没有在用的客户账户，录不了单。先到
                        <a href="#/party-contracts" className={linkClass}>
                          「客户与合同」
                        </a>
                        给客户开账户
                      </Hint>
                    ) : null}
                  </div>
                )}
              </Slot>
              {slot('reference', '客户单号', {
                must: true,
                mono: true,
                children: taken ? (
                  <span role="status" className="mt-1 block type-caption leading-5 text-idpxyz-text">
                    {taken.doubles ? '客户自己下过这一单' : '录过了'}：
                    <a href={shipmentHash(taken.row.shipmentRequestId)} className={linkClass + ' font-mono'}>
                      {shipmentDisplayNoOf(taken.row)}
                    </a>
                    {taken.doubles ? '。再录会多出一票' : withdrawn ? '，已经撤回了。再录要换一个单号' : '。再录一次不会多建'}
                  </span>
                ) : null,
              })}
              <ServiceProductField customerAccountId={form.customer} value={form.product} onChange={(product) => change({ product })} required error={problems.product} />
              {slot('original', '客户指令原件', { must: true, placeholder: '如 MAIL-20261201-03', children: <Hint>{originalHint}</Hint> })}
            </div>

            <div className="grid gap-x-10 gap-y-5 border-t border-idpxyz-border pt-5 lg:grid-cols-2">
              <IntakeParty
                side="sender"
                title="寄件"
                party={form.sender}
                problems={problems}
                onChange={party('sender')}
                aside={
                  lastPlace?.addressLine ? (
                    <button type="button" className={linkClass} title={lastPlace.addressLine} onClick={() => {
                        party('sender')(partyOf(lastPlace));
                        setCarried((now) => ({ ...now, sender: partyOf(lastPlace) }));
                      }}>
                      照上一票填：{[lastPlace.contactName, lastPlace.city].filter(Boolean).join(' · ') || lastPlace.addressLine}
                    </button>
                  ) : null
                }
              />
              <IntakeParty
                side="recipient"
                title="收件"
                warehouse={form.toWarehouse}
                party={form.recipient}
                problems={problems}
                onChange={party('recipient')}
                aside={
                  <div role="group" aria-label="送到哪里" className="bp-seg type-body">
                    <button type="button" aria-pressed={!form.toWarehouse} onClick={() => change({ toWarehouse: false })}>
                      收件人
                    </button>
                    <button type="button" aria-pressed={form.toWarehouse} title="送往电商平台仓，如亚马逊 FBA：一个平台货件录一票，一箱一件" onClick={() => change({ toWarehouse: true })}>
                      平台仓
                    </button>
                  </div>
                }
              >
                <Slot label="地址性质">
                  <select className={inputClass} value={form.nature} onChange={(e) => change({ nature: e.target.value as IntakeForm['nature'] })}>
                    <option value="">客户没说</option>
                    <option value="COMMERCIAL">商业地址</option>
                    <option value="RESIDENTIAL">住宅地址</option>
                  </select>
                  {form.toWarehouse ? null : <Hint>按住宅加收的价要靠它才算得出</Hint>}
                </Slot>
                <Slot label="客户要求的开始时间" issue={problems.startsAt}>
                  <input type="datetime-local" className={inputClass} value={form.startsAt} data-wrong={problems.startsAt ? '' : undefined} onChange={(e) => change({ startsAt: e.target.value })} />
                  <Hint>客户没说就空着。按 {zoneLabel(zone, new Date())} 填</Hint>
                </Slot>
                {form.toWarehouse ? (
                  <div className="col-span-2 grid grid-cols-3 gap-x-3">
                    {slot('platform', '平台', { placeholder: '如 AMAZON' })}
                    {slot('shipmentId', '平台货件号', { mono: true, placeholder: '亚马逊的 Shipment ID' })}
                    {slot('referenceId', '平台参考号', { mono: true, placeholder: '没有就空着' })}
                  </div>
                ) : null}
              </IntakeParty>
            </div>

            <Block
              title={form.toWarehouse ? '箱子' : '包裹'}
              aside={
                <>
                  <Units label="重量按" value={form.weightUnit} options={weightUnits} onChange={(weightUnit) => change({ weightUnit })} />
                  <Units label="尺寸按" value={form.sizeUnit} options={sizeUnits} onChange={(sizeUnit) => change({ sizeUnit })} />
                </>
              }
            >
              <EntryGrid<keyof PieceForm>
                key={`pieces-${serial}`}
                label={form.toWarehouse ? '箱子' : '包裹'}
                what={boxWord}
                columns={pieceGrid}
                rows={form.pieces as unknown as Record<keyof PieceForm, string>[]}
                blank={emptyPiece as unknown as Record<keyof PieceForm, string>}
                prefix="piece"
                problems={problems}
                sides={['length', 'width', 'height']}
                isFresh={freshPiece(form, carried) as unknown as (row: Record<keyof PieceForm, string>) => boolean}
                units={{ weight: form.weightUnit, size: form.sizeUnit }}
                words={{ weight: '重量', size: '尺寸', money: '' }}
                onRows={(turn) => setForm((now) => ({ ...now, pieces: turn(now.pieces as unknown as Record<keyof PieceForm, string>[]) as unknown as PieceForm[] }))}
                onRemove={(at) => setForm((now) => ({ ...now, pieces: now.pieces.filter((_, i) => i !== at), packing: withoutPackingBox(now.packing, at) }))}
                onPasted={(rows, dropped, units) =>
                  setForm((now) => ({
                    ...now,
                    pieces: rows as unknown as PieceForm[],
                    packing: dropped.reduceRight(withoutPackingBox, now.packing),
                    weightUnit: units.weight ?? now.weightUnit,
                    sizeUnit: units.size ?? now.sizeUnit,
                  }))
                }
                tools={form.pieces.length > 1 ? <PieceTools form={form} what={boxWord} onPieces={(turn) => setForm((now) => ({ ...now, pieces: turn(now.pieces) }))} /> : <AddMany what={boxWord} onAdd={(n) => setForm((now) => ({ ...now, pieces: [...now.pieces, ...Array.from({ length: n }, () => emptyPiece)] }))} />}
              />
            </Block>

            <Block
              title="货物明细"
              aside={
                <>
                  <label className="flex items-center gap-1.5 type-body text-idpxyz-breadcrumb">
                    内件性质
                    <select className={inputClass + ' !w-auto'} value={form.category} data-wrong={problems.category ? '' : undefined} onChange={(e) => change({ category: e.target.value })}>
                      <option value="">客户没说</option>
                      {contentCategoryOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {form.category === 'OTHER' ? <input className={inputClass + ' !w-[200px]'} aria-label="是什么货" placeholder="是什么，一句话" value={form.categoryNote} onChange={(e) => change({ categoryNote: e.target.value })} /> : null}
                  <label className="flex items-center gap-1.5 type-body text-idpxyz-breadcrumb" data-wrong={problems.currency ? '' : undefined}>
                    币种
                    <span className="w-[170px]">
                      <EnabledCurrencyPicker value={form.currency} ariaLabel="币种" bare onChange={(currency) => change({ currency })} />
                    </span>
                  </label>
                  <Units label="净重按" value={form.netWeightUnit} options={weightUnits} onChange={(netWeightUnit) => change({ netWeightUnit })} />
                </>
              }
            >
              {problems.category || problems.currency ? <p className="mb-2 type-body text-idpxyz-danger">{[problems.category, problems.currency].filter(Boolean).join('；')}</p> : null}
              <EntryGrid<GoodsKey>
                key={`goods-${serial}`}
                label="货物明细"
                what="行"
                columns={goodsGrid}
                known={goodsColumns}
                rows={form.goods}
                blank={emptyGoodsLine}
                prefix="goods"
                problems={problems}
                mayEmpty
                isFresh={freshLine(carried) as (row: Record<GoodsKey, string>) => boolean}
                units={{ weight: form.netWeightUnit, money: form.currency }}
                words={{ weight: '净重', size: '', money: '价' }}
                onRows={(turn) => setForm((now) => ({ ...now, goods: turn(now.goods) as IntakeForm['goods'] }))}
                onRemove={(at) => setForm((now) => ({ ...now, goods: now.goods.length > 1 ? now.goods.filter((_, i) => i !== at) : [emptyGoodsLine], packing: withoutPackingLine(now.packing, at) }))}
                onPasted={(rows, dropped, units) =>
                  setForm((now) => ({
                    ...now,
                    goods: rows as IntakeForm['goods'],
                    packing: dropped.reduceRight(withoutPackingLine, now.packing),
                    netWeightUnit: units.weight ?? now.netWeightUnit,
                    currency: units.money ?? now.currency,
                  }))
                }
                tools={
                  <button type="button" className={linkClass} disabled={wide && !allGoods} onClick={() => setAllGoods((now) => !now)}>
                    {wide ? '收起 SKU、平台订单' : '还有 SKU、平台订单'}
                  </button>
                }
              />
              {mayPack(form) ? (
                <div className="mt-4 space-y-3">
                  <label className="flex w-fit items-center gap-2 type-body text-idpxyz-text">
                    <input type="checkbox" checked={form.packed} onChange={(e) => change({ packed: e.target.checked })} />
                    {form.pieces.length > 1 ? `分到每${boxWord}：哪${boxWord}装了哪几行` : '报装箱：上面的货都在这一箱里'}
                    <span className="text-idpxyz-breadcrumb">只有发票、没有箱单的不用报</span>
                  </label>
                  {form.packed ? (
                    <div data-wrong={problems.packing ? '' : undefined}>
                      {form.pieces.length > 1 ? <PackingMatrixEditor lines={form.goods} what={boxWord} boxNames={form.pieces.map((piece, at) => `${at + 1}. ${piece.number.trim() || piece.boxLabel.trim() || '没填号'}`)} matrix={form.packing} onChange={(packing) => change({ packing })} /> : null}
                      {problems.packing && (form.pieces.length === 1 || !packingFilled(form.goods, form.packing, form.pieces.length)) ? <p className="mt-2 type-body text-idpxyz-danger">{problems.packing}</p> : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </Block>
          </fieldset>
        </form>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-t border-idpxyz-border px-6 py-3">
        <span className="type-body text-idpxyz-text tabular-nums">
          {form.pieces.length} {boxWord}
          {weight ? ` · ${weight} ${form.weightUnit}` : ''}
          {value ? ` · 货值 ${value} ${form.currency}`.trimEnd() : ''}
        </span>
        {alarm ? (
          <p role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
            {alarm}
          </p>
        ) : (
          <span className="flex-1" />
        )}
        {tried && left ? (
          <button type="button" className={linkClass} onClick={() => point('[data-wrong]')}>
            还差 {left} 处，去填
          </button>
        ) : null}
        <Button type="submit" form="shipment-intake" variant="default" className={primaryActionClass} disabled={busy} title="Ctrl+Enter">
          {busy ? '正在提交…' : '提交运单'}
        </Button>
      </div>
      {guard.dialog}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键">
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键
            </h2>
            <KeyTable
              title="表里"
              lines={[
                ['下一行，末行加一行', '回车'],
                ['上下换行', '↑ ↓'],
                ['照上一行', 'Ctrl D'],
                ['粘进来一整块', 'Ctrl V'],
                ['提交', 'Ctrl 回车'],
              ]}
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AddMany({ what, onAdd }: { what: string; onAdd: (n: number) => void }) {
  const [count, setCount] = useState('');
  const n = Number(count);
  const ready = Number.isInteger(n) && n >= 1 && n <= 500;
  return (
    <span className="inline-flex items-center gap-1.5 type-body text-idpxyz-breadcrumb">
      再加
      <input
        className={inputClass + ' !w-[56px]'}
        inputMode="numeric"
        aria-label={`再加几${what}`}
        value={count}
        onChange={(e) => setCount(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !ready) return;
          e.preventDefault();
          onAdd(n);
          setCount('');
        }}
      />
      {what}
      <button
        type="button"
        className={linkClass}
        disabled={!ready}
        onClick={() => {
          onAdd(n);
          setCount('');
        }}
      >
        加上
      </button>
    </span>
  );
}

/** 几十箱时省手的三样：再加几箱、号按序号填、其余照头一箱。只填空着的，照箱上抄好的不动。 */
function PieceTools({ form, what, onPieces }: { form: IntakeForm; what: string; onPieces: (turn: (now: PieceForm[]) => PieceForm[]) => void }) {
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<'number' | 'boxLabel'>('number');
  const [prefix, setPrefix] = useState<string | null>(null);
  const [first, setFirst] = useState('1');
  const [width, setWidth] = useState('3');
  const put = prefix ?? (field === 'number' && form.reference.trim() ? `${form.reference.trim()}-` : '');
  const ready = /^\d+$/.test(first) && /^\d+$/.test(width) && Number(width) >= 1 && Number(width) <= 12;
  const [head] = form.pieces;
  const kind = form.toWarehouse ? field : 'number';
  return (
    <>
      <AddMany what={what} onAdd={(n) => onPieces((now) => [...now, ...Array.from({ length: n }, () => emptyPiece)])} />
      <button type="button" className={linkClass} disabled={!head.weight.trim() && !head.length.trim()} title="只填空着的格" onClick={() => onPieces(likeFirst)}>
        重量尺寸照头一{what}
      </button>
      {open ? (
        <span className="inline-flex flex-wrap items-center gap-1.5 type-body text-idpxyz-breadcrumb">
          {form.toWarehouse ? (
            <select className={inputClass + ' !w-auto'} aria-label="给哪一列排号" value={field} onChange={(e) => setField(e.target.value as typeof field)}>
              <option value="number">客户包裹号</option>
              <option value="boxLabel">平台箱标号</option>
            </select>
          ) : (
            '包裹号'
          )}
          <input className={inputClass + ' !w-[170px] font-mono'} aria-label="号的开头" placeholder="开头，如 FBA15XXXXU" value={put} onChange={(e) => setPrefix(e.target.value)} />从
          <input className={inputClass + ' !w-[56px]'} inputMode="numeric" aria-label="从几号起" value={first} onChange={(e) => setFirst(e.target.value)} />起，
          <input className={inputClass + ' !w-[48px]'} inputMode="numeric" aria-label="几位数" value={width} onChange={(e) => setWidth(e.target.value)} />
          位数
          <button
            type="button"
            className={linkClass}
            disabled={!ready}
            onClick={() => {
              onPieces((now) => numbered(now, kind, put, Number(first), Number(width)));
              setOpen(false);
            }}
          >
            填上空着的
          </button>
        </span>
      ) : (
        <button type="button" className={linkClass} onClick={() => setOpen(true)}>
          按序号排号
        </button>
      )}
    </>
  );
}
