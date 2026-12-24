import { useId, useState, type ReactNode } from 'react';
import { FilePenLine } from 'lucide-react';
import { labelFor } from '../../vocabulary/status';
import { FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { Slot } from '../party/PublicationRun';
import { addressReminders } from '../reference-data/country-rules';
import { SubdivisionOptions } from '../refdata-labels';
import { useAddressRules } from '../use-address-rules';
import type { AddressPlaceRecord, ShipmentRequestDetail } from './api';
import { emptyGoodsLine } from './goods-form';
import { GoodsLinesEditor } from './GoodsLinesEditor';
import { originalHint } from './on-behalf';
import { emptySupplementForm, mayRestate, placeFieldWords, supplementDraftOf, supplementProblems, type ParcelPatchForm, type PlacePatchForm, type SupplementForm as Form } from './on-behalf-supplement';
import { withoutBlankGoodsLines, withoutPackingLine } from './packing-form';
import { PackingMatrixEditor } from './PackingMatrixEditor';
import { parcelNoOf, shipmentDisplayNoOf } from './ref-no';
import { ServiceProductField } from './ServiceProductField';
import { supplementJob } from './shipment-draft';
import { Line, Note, useShipmentWrite, type SheetForm } from './shipment-fields';
import { addressNatureWords } from './shipment-journey';
import { supplementGapLinesOf } from './supplement-gaps';

// 客户把缺的资料补来，照他的原件替他填。只填这次补的那几格：格子里的灰字是运单上现在的，空着的服务端照原样带过来。
// 打开时读到的那一版就是补充的基准；之后运单换了版，服务端答基准过期，不会盖到没看过的内容上。

const sections = { places: '寄件与收件', parcels: '包裹的重量、尺寸与箱标号', service: '服务产品与平台货件', goods: '货物明细与装箱分配' } as const;
type Section = keyof typeof sections;

/** 有问题的格归哪一节：收着的节要展开，不然错挂在里头看不见。 */
function sectionOf(problem: string): Section | null {
  if (/^p\d+\./.test(problem)) return 'parcels';
  if (problem === 'platform' || problem === 'shipmentId') return 'service';
  return problem === 'original' || problem === 'nothing' ? null : 'goods';
}
/** 缺的那几样在哪一节：打开时先展开它。 */
function sectionOfGap(reason: string): Section {
  if (/WEIGHT|MEASUREMENT|DIMENSIONS|BOX_LABEL/.test(reason)) return 'parcels';
  if (reason === 'PLATFORM_SHIPMENT_DECLARED') return 'service';
  return /GOODS|PACKING/.test(reason) ? 'goods' : 'places';
}

const nowWord = (value: string | undefined) => value || '没报';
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

function PlaceFields({ side, patch, record, onChange }: { side: '寄件' | '收件'; patch: PlacePatchForm; record: AddressPlaceRecord | undefined; onChange: (patch: PlacePatchForm) => void }) {
  const regions = useId();
  // 国家这次没改，就照运单上现有的那个认；没补的格不提醒，空着就是不改。
  const countryCode = patch.countryCode.trim() || (record?.countryCode ?? '');
  const rules = useAddressRules(countryCode);
  const said = addressReminders({ countryCode, postalCode: patch.postalCode, region: patch.region }, rules, { blankIsUnchanged: true });
  const reminders: Partial<Record<keyof PlacePatchForm, string | null>> = { countryCode: patch.countryCode.trim() ? said.country : null, postalCode: said.postal, region: said.region };
  const nature = record?.addressNature ? (addressNatureWords[record.addressNature] ?? record.addressNature) : '';
  return (
    <fieldset className="m-0 min-w-0 space-y-2 border-0 p-0">
      <legend className="mb-1 type-body font-semibold text-idpxyz-text">{side}</legend>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        {placeFieldWords.map(([field, word]) => {
          const now = record?.[placeNow[field]] as string | undefined;
          return (
            <div key={field} className={field === 'address' ? 'col-span-2' : undefined}>
              <Slot label={`${side}${field === 'region' ? (said.regionWord ?? word) : word}`}>
                {field === 'region' ? <SubdivisionOptions id={regions} rows={rules.subdivisions} /> : null}
                <input
                  className={inputClass}
                  title={now ? `现在是 ${now}` : undefined}
                  value={patch[field]}
                  autoComplete="off"
                  list={field === 'region' ? regions : undefined}
                  placeholder={now || (field === 'phone' ? said.phonePlaceholder : undefined) || '没报'}
                  onChange={(e) => onChange({ ...patch, [field]: e.target.value })}
                />
                {reminders[field] ? (
                  <span role="status" className="mt-1 block type-caption leading-5 text-idpxyz-text">
                    {reminders[field]}
                  </span>
                ) : null}
              </Slot>
            </div>
          );
        })}
        {side === '收件' ? (
          <Slot label="收件地址性质">
            <select className={inputClass} value={patch.addressNature} onChange={(e) => onChange({ ...patch, addressNature: e.target.value as PlacePatchForm['addressNature'] })}>
              <option value="">不改（{nature ? `现在是${nature}` : '没报'}）</option>
              <option value="COMMERCIAL">商业地址</option>
              <option value="RESIDENTIAL">住宅地址</option>
            </select>
          </Slot>
        ) : null}
      </div>
    </fieldset>
  );
}

export function SupplementForm({ view, ...sheet }: SheetForm & { view: ShipmentRequestDetail }) {
  const parcels = view.declaredParcels;
  const [blank] = useState(() => JSON.stringify(emptySupplementForm(parcels.length)));
  const [form, setForm] = useState<Form>(() => emptySupplementForm(parcels.length));
  const [open, setOpen] = useState<ReadonlySet<Section>>(() => new Set((view.acceptanceTask.supplementGaps ?? []).map((gap) => sectionOfGap(gap.reason)).concat(view.acceptanceTask.supplementGaps?.length || mayRestate(view) ? [] : ['places'])));
  const write = useShipmentWrite({ ...sheet, unsaved: JSON.stringify(form) !== blank });
  const [checked, setChecked] = useState(false);
  const problems = checked ? supplementProblems(form, parcels) : {};
  const gaps = supplementGapLinesOf(view.acceptanceTask.supplementGaps);
  const change = (patch: Partial<Form>) => setForm((now) => ({ ...now, ...patch }));
  const live = view.state === 'SUBMITTED';

  const submit = () => {
    // 先收掉空行：服务端的行号只数非空行，收掉以后屏上的第几行和装箱分配指的才是同一行。
    const compact = form.redeclareGoods ? withoutBlankGoodsLines(form.lines, form.packing) : { lines: form.lines, matrix: form.packing };
    const next = { ...form, lines: compact.lines.length ? compact.lines : [{ ...emptyGoodsLine }], packing: compact.matrix };
    const found = Object.keys(supplementProblems(next, parcels));
    setForm(next);
    setChecked(true);
    setOpen((now) => new Set([...now, ...found.flatMap((key) => sectionOf(key) ?? [])]));
    void write.write(found.length > 0, [supplementJob(supplementDraftOf(view, next))]);
  };

  const section = (key: Section, children: ReactNode) => (
    <details
      open={open.has(key)}
      className="rounded-lg border border-idpxyz-border"
      onToggle={(e) => {
        const shown = e.currentTarget.open;
        setOpen((now) => {
          if (now.has(key) === shown) return now;
          const next = new Set(now);
          if (shown) next.add(key);
          else next.delete(key);
          return next;
        });
      }}
    >
      <summary className="cursor-pointer px-3 py-2 type-body font-semibold text-idpxyz-text">{sections[key]}</summary>
      <div className="space-y-4 border-t border-idpxyz-border px-3 py-3">{children}</div>
    </details>
  );
  const cell = (index: number, field: keyof ParcelPatchForm, label: string, now: string | undefined) => {
    const issue = problems[`p${index}.${field}`];
    return (
      <Slot label={label} issue={issue}>
        <input
          className={inputClass}
          value={form.parcels[index][field]}
          placeholder={nowWord(now)}
          data-wrong={issue ? '' : undefined}
          onChange={(e) => change({ parcels: form.parcels.map((parcel, at) => (at === index ? { ...parcel, [field]: e.target.value } : parcel)) })}
        />
      </Slot>
    );
  };
  const line = (field: 'platform' | 'shipmentId' | 'referenceId', label: string, now: string | undefined) => (
    <Slot label={label} issue={problems[field]}>
      <input className={inputClass} value={form[field]} placeholder={nowWord(now)} data-wrong={problems[field] ? '' : undefined} onChange={(e) => change({ [field]: e.target.value })} />
    </Slot>
  );

  return (
    <FormFrame icon={FilePenLine} title="补充资料" intro={`${shipmentDisplayNoOf(view)} · 照客户给的原件替他填`} write={write} submit={live ? (form.unchanged ? '重新判断' : '补上') : null} onClose={sheet.onClose} onSubmit={submit}>
      {live ? (
        <>
          {gaps.length ? <Note>现在缺：{gaps.map((gap) => (gap.parcelId ? `包裹 ${parcelNoOf(gap.parcelId)} 的${gap.missing}` : gap.missing)).join('；')}</Note> : null}
          <p className="type-body text-idpxyz-breadcrumb">只填客户这次补的。格子里的灰字是运单上现在的，空着就不改。补上以后系统重新判断能不能受理。</p>
          <Line label="客户指令原件" value={form.original} issue={problems.original ? '没有原件的办不了' : ''} placeholder="如 MAIL-20261201-03" hint={originalHint} onChange={(original) => change({ original })} />
          {mayRestate(view) ? (
            <label className="flex items-start gap-2 rounded-lg border border-idpxyz-border px-3 py-2 type-body text-idpxyz-text">
              <input type="checkbox" className="mt-1" checked={form.unchanged} onChange={(e) => change({ unchanged: e.target.checked })} />
              <span>
                资料没变，钱已经到账，请系统重新判断
                <span className="block type-caption leading-5 text-idpxyz-breadcrumb">光把钱补上，系统不会自己重判。勾上交一次，付款检查重做一遍。原件写到账凭证或客户来信的编号。</span>
              </span>
            </label>
          ) : null}
          {problems.nothing ? <p className="type-body text-idpxyz-danger">{problems.nothing}</p> : null}
          {section(
            'places',
            <>
              <PlaceFields side="寄件" patch={form.sender} record={view.origin} onChange={(sender) => change({ sender })} />
              <PlaceFields side="收件" patch={form.recipient} record={view.destination} onChange={(recipient) => change({ recipient })} />
            </>,
          )}
          {section(
            'parcels',
            <>
              <p className="type-body text-idpxyz-breadcrumb">重量和单位、长宽高和单位各是一组，要改就把这一组填全。</p>
              {parcels.map((parcel, index) => (
                <fieldset key={parcel.parcelId} className="m-0 min-w-0 space-y-2 border-0 p-0">
                  <legend className="mb-1 type-body font-semibold text-idpxyz-text">
                    包裹 {parcelNoOf(parcel.parcelId)}
                    {parcel.customerParcelNumber ? ` · 客户件号 ${parcel.customerParcelNumber}` : ''}
                  </legend>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-3">
                    {cell(index, 'weight', '毛重', parcel.declaredWeightValue)}
                    {cell(index, 'weightUnit', '重量单位', parcel.declaredWeightUnit)}
                    {cell(index, 'length', '长', parcel.dimensions?.length)}
                    {cell(index, 'width', '宽', parcel.dimensions?.width)}
                    {cell(index, 'height', '高', parcel.dimensions?.height)}
                    {cell(index, 'dimensionsUnit', '尺寸单位', parcel.dimensions?.unit)}
                    <div className="col-span-2">{cell(index, 'platformBoxLabel', '平台箱标号', parcel.platformBoxLabel)}</div>
                  </div>
                </fieldset>
              ))}
            </>,
          )}
          {section(
            'service',
            <>
              <ServiceProductField customerAccountId={view.customerAccountId} value={form.requestedServiceProduct} onChange={(requestedServiceProduct) => change({ requestedServiceProduct })} hint={view.requestedServiceProduct ? `现在是 ${view.requestedServiceProduct}。` : '没报。'} blank="不改" />
              <div className="grid grid-cols-2 gap-x-3 gap-y-3">
                {line('platform', '销售平台', view.platformShipment?.platform)}
                {line('shipmentId', '平台货件号', view.platformShipment?.shipmentId)}
                {line('referenceId', '平台参考号', view.platformShipment?.referenceId)}
              </div>
              <p className="type-body text-idpxyz-breadcrumb">平台货件一填就整个换成这里填的，平台和货件号要一起填。</p>
            </>,
          )}
          {section(
            'goods',
            <>
              <label className="flex items-start gap-2 type-body text-idpxyz-text">
                <input type="checkbox" className="mt-1" checked={form.redeclareGoods} data-wrong={problems.goods ? '' : undefined} onChange={(e) => change({ redeclareGoods: e.target.checked })} />
                <span>
                  重报货物明细与装箱分配
                  <span className="block type-caption leading-5 text-idpxyz-breadcrumb">不能只改一行：勾了就照客户补来的清单整段重填，运单上现有的整段换掉。</span>
                </span>
              </label>
              {problems.goods ? <p className="type-body text-idpxyz-danger">{problems.goods}</p> : null}
              {form.redeclareGoods ? (
                <div className="space-y-4" data-wrong={Object.keys(problems).some((key) => key !== 'goods' && sectionOf(key) === 'goods') ? '' : undefined}>
                  <GoodsLinesEditor
                    lines={form.lines}
                    contentCategory={form.contentCategory}
                    contentCategoryNote={form.contentCategoryNote}
                    errors={problems}
                    onChangeLine={(index, field, value) => change({ lines: form.lines.map((each, at) => (at === index ? { ...each, [field]: value } : each)) })}
                    onAddLine={() => change({ lines: [...form.lines, { ...emptyGoodsLine }] })}
                    onRemoveLine={(index) => change({ lines: form.lines.filter((_, at) => at !== index), packing: withoutPackingLine(form.packing, index) })}
                    onChangeCategory={(contentCategory) => change({ contentCategory })}
                    onChangeCategoryNote={(contentCategoryNote) => change({ contentCategoryNote })}
                  />
                  <p className="type-body text-idpxyz-breadcrumb">每箱装了哪几行、各多少。可以整张不填；要填就每箱都填，每行各箱加起来等于这一行的数量。</p>
                  <PackingMatrixEditor lines={form.lines} boxNames={parcels.map((parcel, index) => `${index + 1}. ${parcel.customerParcelNumber ?? parcelNoOf(parcel.parcelId)}`)} matrix={form.packing} onChange={(packing) => change({ packing })} />
                </div>
              ) : null}
            </>,
          )}
        </>
      ) : (
        <Note>这一票已经{labelFor(view.state)}，补不了资料。</Note>
      )}
    </FormFrame>
  );
}
