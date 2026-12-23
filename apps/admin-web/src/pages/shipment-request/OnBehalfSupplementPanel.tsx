import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { StatusPill } from '../../components/StatusPill';
import {
  supplementShipmentRequest,
  type AddressPlaceRecord,
  type ApiResult,
  type DeclaredParcelRecord,
  type ShipmentRequestDetail,
  type SupplementResponseBody,
} from './api';
import { Field, inputClass, NoticeCard } from './controls';
import { addressReminders, type AddressReminders } from '../reference-data/country-rules';
import { SubdivisionOptions } from '../refdata-labels';
import { useAddressRules, type AddressRules } from '../use-address-rules';
import { emptyGoodsLine } from './goods-form';
import { GoodsLinesEditor } from './GoodsLinesEditor';
import { addressNatureWords } from './shipment-journey';
import { originalHint } from './on-behalf';
import {
  emptySupplementForm,
  placeFieldWords,
  supplementDraftOf,
  supplementProblems,
  supplementSummaryOf,
  type ParcelPatchForm,
  type PlacePatchForm,
  type SupplementForm,
} from './on-behalf-supplement';
import { withoutBlankGoodsLines, withoutPackingLine } from './packing-form';
import { PackingMatrixEditor } from './PackingMatrixEditor';
import { supplementOutcomeViews, type OutcomeView } from './presentation';
import { parcelNoOf } from './ref-no';
import { ParcelNo } from './refs';
import { ResultPanel } from './ResultPanel';
import { ServiceProductField } from './ServiceProductField';
import { shipmentRefText } from './shipment-ref';
import { supplementGapLinesOf } from './supplement-gaps';

// 运单详情上的代录补充（dox/decisions.md「运单代录」）：运单停在等客户补充、客户把缺的资料补来时，运营照客户的指令原件
// 替他填。只填客户这次补的那几格——每格下面写着运单上现在是什么，没填的服务端照原样带过来。
//
// 与撤回、取消那一条（OnBehalfPanel）同挂在详情页那一层：办完要重读运单，正文随之重挂。打开时记下的是那一刻读到的运单，
// 它的当前提交版本就是这次补充的基准；之后运单换了版，服务端答基准过期，不会盖到没看过的内容上。

type SectionKey = 'places' | 'parcels' | 'service' | 'goods';

const sectionWords: Record<SectionKey, string> = {
  places: '寄件与收件',
  parcels: '包裹的重量、尺寸与箱标号',
  service: '服务产品与平台货件',
  goods: '货物明细与装箱分配',
};

/** 一个问题键归哪一节：提交时把有问题的节展开，免得错挂在收着的节里看不见。 */
function sectionOfProblem(key: string): SectionKey | null {
  if (/^p\d+\./.test(key)) return 'parcels';
  if (key === 'platform' || key === 'shipmentId') return 'service';
  if (key === 'original' || key === 'nothing') return null;
  return 'goods';
}

const nowWord = (value: string | undefined) => (value ? `现为 ${value}` : '运单上没报');

const placeNow: Record<keyof PlacePatchForm, keyof AddressPlaceRecord> = {
  addressNature: 'addressNature',
  name: 'contactName',
  phone: 'contactPhone',
  countryCode: 'countryCode',
  postalCode: 'postalCode',
  region: 'region',
  city: 'city',
  address: 'addressLine',
};

const unknownOutcome: OutcomeView = {
  label: '结果未收录',
  note: '系统交回了本页还不认识的结果,请按技术详情里的结果码核对记录。',
};

interface PlaceAids {
  rules: AddressRules;
  reminders: AddressReminders;
  regionListId: string;
}

function usePlaceAids(patch: PlacePatchForm, record: AddressPlaceRecord | undefined): PlaceAids {
  const countryCode = patch.countryCode.trim() !== '' ? patch.countryCode : (record?.countryCode ?? '');
  const rules = useAddressRules(countryCode);
  const reminders = addressReminders({ countryCode, postalCode: patch.postalCode, region: patch.region }, rules, { blankIsUnchanged: true });
  // 国家这一格没补时，认不出的是运单上原有的码，不是这次填的，不在空格子下面说它。
  const country = patch.countryCode.trim() === '' ? null : reminders.country;
  return { rules, reminders: { ...reminders, country }, regionListId: useId() };
}

function placeRemind(reminders: AddressReminders, field: keyof PlacePatchForm): string | null {
  if (field === 'countryCode') return reminders.country;
  if (field === 'postalCode') return reminders.postal;
  if (field === 'region') return reminders.region;
  return null;
}

function SupplementOutcomeCard({ body, status }: { body: SupplementResponseBody; status: number }) {
  const view = supplementOutcomeViews[body.outcome] ?? unknownOutcome;
  return (
    <NoticeCard title={view.label} titleClass={view.affirmative ? 'text-idpxyz-accent' : 'text-idpxyz-textBright'}>
      <p className="type-body leading-5 text-idpxyz-textMuted mt-2">{view.note}</p>
      {body.decisionKind ? (
        <p className="mt-2 flex items-center gap-2 type-body leading-5">
          <span className="text-idpxyz-textMuted">已有决定</span>
          <StatusPill code={body.decisionKind} />
        </p>
      ) : null}
      <TechnicalDetails
        rows={[
          { label: 'HTTP 状态', value: String(status) },
          { label: '结果码', value: body.outcome },
          { label: '提交版本', value: body.submissionVersionId ?? '' },
          { label: '未决原因', value: body.pendingReason ?? '' },
          { label: '续办引用', value: body.continuationReference ?? '' },
        ]}
      />
    </NoticeCard>
  );
}

export function OnBehalfSupplementPanel({ view, onClose, onDone }: { view: ShipmentRequestDetail; onClose: () => void; onDone: () => void }) {
  const parcels = view.declaredParcels;
  const [form, setForm] = useState<SupplementForm>(() => emptySupplementForm(parcels.length));
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<Record<SectionKey, boolean>>({ places: true, parcels: false, service: false, goods: false });
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ApiResult<SupplementResponseBody> | null>(null);

  const ref = { shipmentRequestId: view.shipmentRequestId, documentNumber: view.documentNumber };
  const gaps = supplementGapLinesOf(view.acceptanceTask.supplementGaps);
  const update = (change: (current: SupplementForm) => Partial<SupplementForm>) => {
    setForm((current) => ({ ...current, ...change(current) }));
    setProblems({});
  };
  const bindText = (field: 'original' | 'requestedServiceProduct' | 'platform' | 'shipmentId' | 'referenceId') => ({
    className: inputClass,
    value: form[field],
    onChange: (event: { target: { value: string } }) => {
      const value = event.target.value;
      update(() => ({ [field]: value }));
    },
  });

  function ask() {
    // 先收掉空行：服务端的行号只数非空行，收掉之后屏上的「第几行」与装箱分配指的才是同一行。
    const compacted = form.redeclareGoods ? withoutBlankGoodsLines(form.lines, form.packing) : { lines: form.lines, matrix: form.packing };
    const next = { ...form, lines: compacted.lines.length > 0 ? compacted.lines : [{ ...emptyGoodsLine }], packing: compacted.matrix };
    setForm(next);
    const found = supplementProblems(next, parcels);
    setProblems(found);
    const troubled = Object.keys(found)
      .map(sectionOfProblem)
      .filter((section): section is SectionKey => section !== null);
    if (troubled.length > 0) setOpen((current) => ({ ...current, ...Object.fromEntries(troubled.map((section) => [section, true])) }));
    if (Object.keys(found).length === 0) setConfirming(true);
  }

  async function send() {
    setConfirming(false);
    setPending(true);
    try {
      setResult(await supplementShipmentRequest(supplementDraftOf(view, form)));
    } finally {
      setPending(false);
      onDone();
    }
  }

  const section = (key: SectionKey, children: React.ReactNode) => (
    <details
      open={open[key]}
      onToggle={(event) => {
        const next = (event.currentTarget as HTMLDetailsElement).open;
        setOpen((current) => (current[key] === next ? current : { ...current, [key]: next }));
      }}
      className="rounded border border-idpxyz-border"
    >
      <summary className="cursor-pointer px-3 py-2 type-body font-bold text-idpxyz-textBright">{sectionWords[key]}</summary>
      <div className="space-y-3 border-t border-idpxyz-border px-3 py-3">{children}</div>
    </details>
  );

  // 补的那一格对着当地的写法提醒：国家这次没改就按运单上现有的那个认；没补的格不提醒，空着即不改。
  const placeAids = {
    sender: usePlaceAids(form.sender, view.origin),
    recipient: usePlaceAids(form.recipient, view.destination),
  };

  const place = (side: 'sender' | 'recipient', title: string, record: AddressPlaceRecord | undefined) => (
    <fieldset className="space-y-2">
      <legend className="type-body font-bold text-idpxyz-text">{title}</legend>
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        {placeFieldWords.map(([field, word]) => (
          <div key={field} className={field === 'address' ? 'col-span-2' : undefined}>
            <Field
              label={`${title}${field === 'region' ? (placeAids[side].reminders.regionWord ?? word) : word}`}
              hint={nowWord(record?.[placeNow[field]])}
              remind={placeRemind(placeAids[side].reminders, field)}
            >
              {field === 'region' ? <SubdivisionOptions id={placeAids[side].regionListId} rows={placeAids[side].rules.subdivisions} /> : null}
              <input
                className={inputClass}
                value={form[side][field]}
                autoComplete="off"
                list={field === 'region' ? placeAids[side].regionListId : undefined}
                placeholder={field === 'phone' ? placeAids[side].reminders.phonePlaceholder : undefined}
                onChange={(event) => {
                  const value = event.target.value;
                  update((current) => ({ [side]: { ...current[side], [field]: value } }));
                }}
              />
            </Field>
          </div>
        ))}
        {side === 'recipient' ? (
          <div className="col-span-2">
            <Field
              label="收件地址性质"
              hint={nowWord(record?.addressNature ? (addressNatureWords[record.addressNature] ?? record.addressNature) : undefined)}
            >
              <select
                className={inputClass}
                value={form.recipient.addressNature}
                onChange={(event) => {
                  const value = event.target.value as PlacePatchForm['addressNature'];
                  update((current) => ({ recipient: { ...current.recipient, addressNature: value } }));
                }}
              >
                <option value="">不改</option>
                <option value="COMMERCIAL">商业地址</option>
                <option value="RESIDENTIAL">住宅地址</option>
              </select>
            </Field>
          </div>
        ) : null}
      </div>
    </fieldset>
  );

  const parcelInput = (index: number, field: keyof ParcelPatchForm, label: string, now: string | undefined, mono = false) => (
    <Field label={label} error={problems[`p${index}.${field}`]} hint={nowWord(now)}>
      <input
        className={`${inputClass}${mono ? ' font-mono' : ''}`}
        value={form.parcels[index][field]}
        onChange={(event) => {
          const value = event.target.value;
          update((current) => ({ parcels: current.parcels.map((parcel, at) => (at === index ? { ...parcel, [field]: value } : parcel)) }));
        }}
      />
    </Field>
  );

  const parcelRow = (record: DeclaredParcelRecord, index: number) => (
    <fieldset key={record.parcelId} className="space-y-2">
      <legend className="type-body text-idpxyz-textMuted">
        包裹 <ParcelNo parcelId={record.parcelId} className="text-idpxyz-text" />
        {record.customerParcelNumber ? ` · 客户件号 ${record.customerParcelNumber}` : ''}
      </legend>
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        {parcelInput(index, 'weight', '毛重', record.declaredWeightValue)}
        {parcelInput(index, 'weightUnit', '重量单位', record.declaredWeightUnit)}
        {parcelInput(index, 'length', '长', record.dimensions?.length)}
        {parcelInput(index, 'width', '宽', record.dimensions?.width)}
        {parcelInput(index, 'height', '高', record.dimensions?.height)}
        {parcelInput(index, 'dimensionsUnit', '尺寸单位', record.dimensions?.unit)}
        <div className="col-span-2">{parcelInput(index, 'platformBoxLabel', '平台箱标号', record.platformBoxLabel, true)}</div>
      </div>
    </fieldset>
  );

  const named = supplementSummaryOf(form, parcels, parcelNoOf);

  return (
    <section
      aria-label="替客户补充资料"
      className="max-h-[70%] shrink-0 overflow-y-auto border-b border-idpxyz-border bg-idpxyz-sidebar px-4 py-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="type-value font-bold text-idpxyz-textBright">替客户补充资料</h2>
          <p className="mt-0.5 type-caption text-idpxyz-textMuted">
            客户把缺的资料补来时用。只填客户这次补的那几格，没填的照运单上现在的样子留着；补完立一个新的提交版本，受理判断重新来。
          </p>
          {/* 缺口是打开那一刻读到的：补完之后它已经过时，结果卡下面的正文会说现在怎样。 */}
          {gaps.length > 0 && result === null ? (
            <p className="mt-1 type-caption text-idpxyz-text">
              现在缺：{gaps.map((line) => (line.parcelId ? `包裹 ${parcelNoOf(line.parcelId)} 的${line.missing}` : line.missing)).join('；')}
            </p>
          ) : null}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} disabled={pending} aria-label="收起" title="收起">
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      {result === null ? (
        <div className="mt-3 space-y-3">
          <Field label="客户指令原件" required error={problems.original} hint={originalHint}>
            <input {...bindText('original')} />
          </Field>

          {section(
            'places',
            <>
              {place('sender', '寄件', view.origin)}
              {place('recipient', '收件', view.destination)}
            </>,
          )}

          {section(
            'parcels',
            <>
              <p className="type-caption text-idpxyz-textMuted">毛重与单位是一组、长宽高与单位是一组：要改就把这一组填全，整组换掉。</p>
              {parcels.map(parcelRow)}
            </>,
          )}

          {section(
            'service',
            <>
              <ServiceProductField
                customerAccountId={view.customerAccountId}
                value={form.requestedServiceProduct}
                onChange={(requestedServiceProduct) => update(() => ({ requestedServiceProduct }))}
                hint={`${nowWord(view.requestedServiceProduct)}。`}
                blank="不改"
              />
              <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                <Field label="销售平台" error={problems.platform} hint={nowWord(view.platformShipment?.platform)}>
                  <input {...bindText('platform')} />
                </Field>
                <Field label="平台货件号" error={problems.shipmentId} hint={nowWord(view.platformShipment?.shipmentId)}>
                  <input {...bindText('shipmentId')} className={`${inputClass} font-mono`} />
                </Field>
                <div className="col-span-2">
                  <Field label="平台参考号" hint={nowWord(view.platformShipment?.referenceId)}>
                    <input {...bindText('referenceId')} className={`${inputClass} font-mono`} />
                  </Field>
                </div>
              </div>
              <p className="type-caption text-idpxyz-textMuted">平台货件填了就整个换成这里填的：平台与平台货件号要一起填。</p>
            </>,
          )}

          {section(
            'goods',
            <>
              <label className="flex items-start gap-2 type-body text-idpxyz-text">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={form.redeclareGoods}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    update(() => ({ redeclareGoods: checked }));
                  }}
                />
                <span>
                  重报货物明细与装箱分配
                  <span className="block type-caption text-idpxyz-textMuted">
                    这一段不能只改一行：勾了就照客户补来的清单整段重填，运单上现有的货物明细与装箱分配整段换掉。
                  </span>
                </span>
              </label>
              {problems.goods ? <p className="type-caption text-idpxyz-textBright">{problems.goods}</p> : null}
              {form.redeclareGoods ? (
                <>
                  <GoodsLinesEditor
                    lines={form.lines}
                    contentCategory={form.contentCategory}
                    contentCategoryNote={form.contentCategoryNote}
                    errors={problems}
                    onChangeLine={(index, field, value) =>
                      update((current) => ({ lines: current.lines.map((line, at) => (at === index ? { ...line, [field]: value } : line)) }))
                    }
                    onAddLine={() => update((current) => ({ lines: [...current.lines, { ...emptyGoodsLine }] }))}
                    onRemoveLine={(index) =>
                      update((current) => ({
                        lines: current.lines.filter((_, at) => at !== index),
                        packing: withoutPackingLine(current.packing, index),
                      }))
                    }
                    onChangeCategory={(value) => update(() => ({ contentCategory: value }))}
                    onChangeCategoryNote={(value) => update(() => ({ contentCategoryNote: value }))}
                  />
                  <p className="type-caption text-idpxyz-textMuted">
                    每箱装了哪几行各多少。可以整张不填（整票一份清单）；填就每箱都填、每行各箱加起来等于这一行的数量。
                  </p>
                  <PackingMatrixEditor
                    lines={form.lines}
                    boxNames={parcels.map((record, index) => `${index + 1}. ${record.customerParcelNumber ?? parcelNoOf(record.parcelId)}`)}
                    matrix={form.packing}
                    onChange={(packing) => update(() => ({ packing }))}
                  />
                </>
              ) : null}
            </>,
          )}

          {problems.nothing ? <p className="type-caption text-idpxyz-textBright">{problems.nothing}</p> : null}
          <Button variant="secondary" disabled={pending} onClick={ask}>
            {pending ? '正在提交…' : '补充这票运单'}
          </Button>
        </div>
      ) : (
        <div className="mt-3">
          <ResultPanel result={result} pending={false} renderOutcome={(body, status) => <SupplementOutcomeCard body={body} status={status} />} />
        </div>
      )}

      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        title="替客户补充资料"
        message={
          `将替客户给${shipmentRefText(ref)}补上：${named.join('、')}。没提到的格照运单上现在的样子留着；` +
          `补完立一个新的提交版本，受理判断重新来。所凭原件：${form.original.trim()}。代录人记为你本人。`
        }
        confirmLabel="确认补充"
        cancelLabel="先不补充"
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </section>
  );
}
