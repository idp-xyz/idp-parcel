import { useId, useState } from 'react';
import { useEntryHiddenHint } from '../../components/registration';
import { OnBehalfEntryHidden } from './OnBehalfEntryHidden';
import { pendingText } from '../../components/action-feedback';
import { onBehalfSubmissionPath, submitShipmentRequest, type ApiResult, type DeclaredParcelDraft, type ShipmentRequestDraft, type SubmitResponseBody } from './api';
import { emptyEnvelope, envelopeProblems, onBehalfSubmissionOf, type OnBehalfEnvelope } from './on-behalf';
import { OnBehalfEnvelopeSection } from './OnBehalfEnvelopeSection';
import { emptyGoodsLine, goodsDraftOfLines, validateGoodsLines, type GoodsLineForm } from './goods-form';
import {
  packingDraftsOf,
  packingErrorsOf,
  withoutBlankGoodsLines,
  withoutPackingBox,
  withoutPackingLine,
  type PackingMatrix,
} from './packing-form';
import { duplicatedAt, positiveDecimal, requestEffectiveAtOf } from './form-shapes';
import { objectNouns } from '../../vocabulary/objects';
import { currentDisplayTimeZone, zoneLabel } from '../moment';
import { Field, inputClass, Section } from './controls';
import { addressReminders } from '../reference-data/country-rules';
import { SubdivisionOptions } from '../refdata-labels';
import { useAddressRules } from '../use-address-rules';
import { GoodsLinesEditor } from './GoodsLinesEditor';
import { PackingMatrixEditor } from './PackingMatrixEditor';
import { SubmitOutcomeCard } from './SubmitOutcomeCard';
import { ResultPanel } from './ResultPanel';
import { ServiceProductField } from './ServiceProductField';

// 新建运单(UC-PS-001 提交表单页)。这一页是运单代录(dox/decisions.md「运单代录」):运营照客户的指令原件替客户录。
// 运单内容只覆盖输入语义契约里「客户可声明」的各组;此外只多两格——替哪个客户录、凭的是哪一份原件
// (OnBehalfEnvelopeSection)。租户与代录人由服务端按登录身份记下,页面不送。
//
// 校验只做形状级(必填与格式),必填的依据是文档或领域构造期就要求在场的东西;
// 真实产品的业务必填、枚举与跨字段条件属 PAR-COM-05/06 与适用 PAR-CUS-*,未登记
// 前一律不预设。屏上的话按填单的说法:「客户单号」是客户委托参考,「包裹」是声明包裹。

interface HeadFormState {
  customerShipmentReference: string;
  requestedServiceProduct: string;
  requestEffectiveAt: string;
  senderRelation: string;
  senderName: string;
  senderPhone: string;
  senderCountryCode: string;
  senderPostalCode: string;
  senderRegion: string;
  senderCity: string;
  senderAddress: string;
  recipientRelation: string;
  recipientName: string;
  recipientPhone: string;
  recipientCountryCode: string;
  recipientPostalCode: string;
  recipientRegion: string;
  recipientCity: string;
  recipientAddress: string;
  recipientAddressNature: '' | 'COMMERCIAL' | 'RESIDENTIAL';
  destinationServiceScope: string;
}

/** 寄件与收件各自那一组格。字段名只差前缀,两边用同一个组件摆。 */
type PartySide = 'sender' | 'recipient';
type PartyField = 'Relation' | 'Name' | 'Phone' | 'CountryCode' | 'PostalCode' | 'Region' | 'City' | 'Address';
const partyKey = (side: PartySide, field: PartyField) => `${side}${field}` as keyof HeadFormState;

interface ParcelFormState {
  customerParcelReference: string;
  declaredWeightValue: string;
  declaredWeightUnit: string;
  declaredLength: string;
  declaredWidth: string;
  declaredHeight: string;
  declaredDimensionsUnit: string;
  serviceNotes: string;
}

const emptyHead: HeadFormState = {
  customerShipmentReference: '',
  requestedServiceProduct: '',
  requestEffectiveAt: '',
  senderRelation: '',
  senderName: '',
  senderPhone: '',
  senderCountryCode: '',
  senderPostalCode: '',
  senderRegion: '',
  senderCity: '',
  senderAddress: '',
  recipientRelation: '',
  recipientName: '',
  recipientPhone: '',
  recipientCountryCode: '',
  recipientPostalCode: '',
  recipientRegion: '',
  recipientCity: '',
  recipientAddress: '',
  recipientAddressNature: '',
  destinationServiceScope: '',
};

const emptyParcel: ParcelFormState = {
  customerParcelReference: '',
  declaredWeightValue: '',
  declaredWeightUnit: '',
  declaredLength: '',
  declaredWidth: '',
  declaredHeight: '',
  declaredDimensionsUnit: '',
  serviceNotes: '',
};

/** 货物明细是委托级的(ADR-0373):几件包裹共用一份货物行;多件时可选报每件装了哪几行。 */
interface GoodsFormState {
  lines: GoodsLineForm[];
  contentCategory: string;
  contentCategoryNote: string;
  /** 多件委托报不报装箱分配;单件委托不出现这一项,一件就是全部。 */
  reportPacking: boolean;
  packing: PackingMatrix;
}

const emptyGoods: GoodsFormState = {
  lines: [{ ...emptyGoodsLine }],
  contentCategory: '',
  contentCategoryNote: '',
  reportPacking: false,
  packing: [],
};

function packingReported(goods: GoodsFormState, parcels: ParcelFormState[]): boolean {
  return goods.reportPacking && parcels.length > 1;
}

const required = '请填写';

function validate(head: HeadFormState, parcels: ParcelFormState[], goods: GoodsFormState): Record<string, string> {
  const errors: Record<string, string> = {};
  const requireText = (key: string, value: string) => {
    if (!value.trim()) errors[key] = required;
  };

  requireText('customerShipmentReference', head.customerShipmentReference);
  requireText('requestedServiceProduct', head.requestedServiceProduct);
  requireText('senderRelation', head.senderRelation);
  requireText('senderAddress', head.senderAddress);
  requireText('recipientRelation', head.recipientRelation);
  requireText('recipientAddress', head.recipientAddress);
  requireText('destinationServiceScope', head.destinationServiceScope);
  if (requestEffectiveAtOf(head.requestEffectiveAt) === null) errors.requestEffectiveAt = '日期和时刻要填全';

  parcels.forEach((parcel, index) => {
    const key = (field: string) => `p${index}.${field}`;
    requireText(key('customerParcelReference'), parcel.customerParcelReference);

    // 毛重必备是领域构造期形状(没有重量的测量装配不出任何估价输入),不是业务默认。
    if (!parcel.declaredWeightValue.trim()) {
      errors[key('declaredWeightValue')] = required;
    } else if (!positiveDecimal(parcel.declaredWeightValue.trim())) {
      errors[key('declaredWeightValue')] = '请填大于 0 的数,如 1.50';
    }
    requireText(key('declaredWeightUnit'), parcel.declaredWeightUnit);

    // 外廓全有或全无:半截外廓在领域构造期即死,页面按同一条拦。
    const dims = [
      ['declaredLength', parcel.declaredLength],
      ['declaredWidth', parcel.declaredWidth],
      ['declaredHeight', parcel.declaredHeight],
      ['declaredDimensionsUnit', parcel.declaredDimensionsUnit],
    ] as const;
    const filled = dims.filter(([, value]) => value.trim() !== '');
    if (filled.length > 0 && filled.length < dims.length) {
      for (const [field, value] of dims) {
        if (!value.trim()) errors[key(field)] = '尺寸要长、宽、高和单位一起填,或都不填';
      }
    }
    for (const field of ['declaredLength', 'declaredWidth', 'declaredHeight'] as const) {
      const value = parcel[field].trim();
      if (value && !positiveDecimal(value)) {
        errors[key(field)] = '请填大于 0 的数';
      }
    }
  });

  // 客户包裹号在一票里要各不相同:服务端按它认件,两件同号必拒。
  for (const index of duplicatedAt(parcels.map((parcel) => parcel.customerParcelReference))) {
    errors[`p${index}.customerParcelReference`] = '与另一件的客户包裹号重了';
  }

  Object.assign(errors, validateGoodsLines(goods.lines, goods.contentCategory));
  if (packingReported(goods, parcels)) Object.assign(errors, packingErrorsOf(goods.lines, goods.packing, parcels.length));
  return errors;
}

function buildDraft(head: HeadFormState, parcels: ParcelFormState[], goods: GoodsFormState): ShipmentRequestDraft {
  const optional = (value: string) => {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  };
  const packing = packingReported(goods, parcels) ? packingDraftsOf(goods.lines, goods.packing, parcels.length) : undefined;
  return {
    customerShipmentReference: head.customerShipmentReference.trim(),
    requestedServiceProduct: head.requestedServiceProduct.trim(),
    // 留空即键缺席:requestEffectiveAt 的缺失/显式存在本身进入内容摘要,
    // 送空串会把「没说」变成「说了个空话」。服务端按 RFC 3339 读,墙钟按显示时区折过去。
    requestEffectiveAt: requestEffectiveAtOf(head.requestEffectiveAt) ?? undefined,
    senderRelation: head.senderRelation.trim(),
    senderAddress: head.senderAddress.trim(),
    recipientRelation: head.recipientRelation.trim(),
    recipientAddress: head.recipientAddress.trim(),
    // 联系人、电话与城市邮编这几格留空即键缺席:服务端把缺席读成「没报」,送空串也一样不进内容,但键缺席才是这一格的原话。
    senderName: optional(head.senderName),
    senderPhone: optional(head.senderPhone),
    senderCity: optional(head.senderCity),
    senderRegion: optional(head.senderRegion),
    senderPostalCode: optional(head.senderPostalCode),
    senderCountryCode: optional(head.senderCountryCode),
    recipientName: optional(head.recipientName),
    recipientPhone: optional(head.recipientPhone),
    recipientCity: optional(head.recipientCity),
    recipientRegion: optional(head.recipientRegion),
    recipientPostalCode: optional(head.recipientPostalCode),
    recipientCountryCode: optional(head.recipientCountryCode),
    // 没选即键缺席:没报是一种真话,计价那头按待判断办,不在这里替客户选一个。
    recipientAddressNature: head.recipientAddressNature === '' ? undefined : head.recipientAddressNature,
    destinationServiceScope: head.destinationServiceScope.trim(),
    parcels: parcels.map<DeclaredParcelDraft>((parcel, index) => ({
      customerParcelReference: parcel.customerParcelReference.trim(),
      declaredWeightValue: parcel.declaredWeightValue.trim(),
      declaredWeightUnit: parcel.declaredWeightUnit.trim(),
      declaredLength: optional(parcel.declaredLength),
      declaredWidth: optional(parcel.declaredWidth),
      declaredHeight: optional(parcel.declaredHeight),
      declaredDimensionsUnit: optional(parcel.declaredDimensionsUnit),
      serviceNotes: optional(parcel.serviceNotes),
      ...(packing ? { packing: packing[index] } : {}),
    })),
    goods: goodsDraftOfLines(goods.lines, goods.contentCategory, goods.contentCategoryNote),
  };
}

const pageTitle = '新建运单';
const pagePurpose =
  '照客户的指令替客户录一票运单。提交后由系统判断能不能受理;受理之前它在运单列表里是「待受理」。';

export function SubmitShipmentRequestPage() {
  const hiddenHint = useEntryHiddenHint(onBehalfSubmissionPath, pageTitle);
  const [head, setHead] = useState<HeadFormState>(emptyHead);
  const [parcels, setParcels] = useState<ParcelFormState[]>([{ ...emptyParcel }]);
  const [goods, setGoods] = useState<GoodsFormState>(emptyGoods);
  const [envelope, setEnvelope] = useState<OnBehalfEnvelope>(emptyEnvelope);
  // 错误在第一次提交之后随表单现算,不存快照:包裹与货物行都按位置编键,去掉一件后存下的快照会把错挂到别的件上。
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ApiResult<SubmitResponseBody> | null>(null);
  const errors = attempted ? { ...envelopeProblems(envelope), ...validate(head, parcels, goods) } : {};

  const setHeadField = (field: keyof HeadFormState) => (value: string) => setHead((current) => ({ ...current, [field]: value }));

  const setParcelField = (index: number, field: keyof ParcelFormState) => (value: string) =>
    setParcels((current) => current.map((parcel, at) => (at === index ? { ...parcel, [field]: value } : parcel)));

  // 各家客户能用的产品不同：换了客户，选好的产品跟着清掉重选。
  const changeEnvelope = (next: OnBehalfEnvelope) => {
    if (next.customerAccountId !== envelope.customerAccountId) setHeadField('requestedServiceProduct')('');
    setEnvelope(next);
  };

  const removeParcel = (index: number) => {
    setParcels((current) => current.filter((_, at) => at !== index));
    setGoods((current) => ({ ...current, packing: withoutPackingBox(current.packing, index) }));
  };
  const setGoodsLine = (index: number, field: keyof GoodsLineForm, value: string) =>
    setGoods((current) => ({ ...current, lines: current.lines.map((line, at) => (at === index ? { ...line, [field]: value } : line)) }));
  const removeGoodsLine = (index: number) =>
    setGoods((current) => ({
      ...current,
      lines: current.lines.filter((_, at) => at !== index),
      packing: withoutPackingLine(current.packing, index),
    }));

  async function handleSubmit() {
    // 先收掉空行:服务端的行号只数非空行,收掉之后屏上的「第几行」与答复里的才是同一行。
    const compacted = withoutBlankGoodsLines(goods.lines, goods.packing);
    const nextGoods = { ...goods, lines: compacted.lines, packing: compacted.matrix };
    setGoods(nextGoods);
    setAttempted(true);
    if (Object.keys({ ...envelopeProblems(envelope), ...validate(head, parcels, nextGoods) }).length > 0) {
      setResult(null);
      return;
    }
    setPending(true);
    try {
      setResult(await submitShipmentRequest(onBehalfSubmissionOf(buildDraft(head, parcels, nextGoods), envelope)));
    } finally {
      setPending(false);
    }
  }

  const errorCount = Object.keys(errors).length;

  if (hiddenHint !== null) {
    return <OnBehalfEntryHidden title={pageTitle} purpose={pagePurpose} width="max-w-[880px]" hint={hiddenHint} />;
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-[880px] mx-auto px-6 py-6 space-y-4">
        <header>
          <h1 className="type-title font-bold text-idpxyz-textBright">{pageTitle}</h1>
          <p className="type-body leading-5 text-idpxyz-textMuted mt-1">{pagePurpose}</p>
        </header>

        <OnBehalfEnvelopeSection envelope={envelope} errors={errors} onChange={changeEnvelope} />

        <Section title="运单信息">
          <div className="grid grid-cols-2 gap-3">
            <Field label="客户单号" required error={errors.customerShipmentReference} hint="客户自己的单号。同一个客户的同一个单号再录一次,系统认得出是同一票,不会建出第二票。">
              <input
                className={inputClass}
                value={head.customerShipmentReference}
                onChange={(event) => setHeadField('customerShipmentReference')(event.target.value)}
              />
            </Field>
            <ServiceProductField
              customerAccountId={envelope.customerAccountId}
              value={head.requestedServiceProduct}
              onChange={setHeadField('requestedServiceProduct')}
              required
              error={errors.requestedServiceProduct}
            />
            <Field
              label="客户要求的开始时间"
              error={errors.requestEffectiveAt}
              hint={`客户没说就留空,不要填现在;按 ${zoneLabel(currentDisplayTimeZone(), new Date())} 读。`}
            >
              <input
                type="datetime-local"
                className={inputClass}
                value={head.requestEffectiveAt}
                onChange={(event) => setHeadField('requestEffectiveAt')(event.target.value)}
              />
            </Field>
          </div>
        </Section>

        <Section title="寄件与收件">
          <div className="grid grid-cols-2 gap-6">
            <PartyFields side="sender" title="寄件" head={head} errors={errors} onChange={setHeadField} />
            <PartyFields side="recipient" title="收件" head={head} errors={errors} onChange={setHeadField} />
          </div>
          <div className="grid grid-cols-2 gap-6 mt-3">
            <Field label="目的地" required error={errors.destinationServiceScope} hint="送到哪个国家或地区。">
              <input className={inputClass} value={head.destinationServiceScope} onChange={(event) => setHeadField('destinationServiceScope')(event.target.value)} />
            </Field>
          </div>
          <p className="type-caption leading-4 text-idpxyz-textMuted mt-3">
            联系人、电话、国家、邮编和城市哪几格必须填,由这票的服务产品定;缺了运单会停在待受理,补齐才继续。
          </p>
          <p className="type-caption leading-4 text-idpxyz-textMuted mt-1">一票运单里的包裹寄收件人和目的地相同;寄收件不同的货请分开建运单。</p>
        </Section>

        <Section title="包裹">
          <div className="space-y-3">
            {parcels.map((parcel, index) => (
              <ParcelCard
                key={index}
                index={index}
                parcel={parcel}
                errors={errors}
                onChange={setParcelField}
                onRemove={() => removeParcel(index)}
                removable={parcels.length > 1}
              />
            ))}
          </div>
          <button
            type="button"
            className="mt-3 rounded border border-idpxyz-border px-3 py-1.5 type-body text-idpxyz-text hover:bg-idpxyz-hover"
            onClick={() => setParcels((current) => [...current, { ...emptyParcel }])}
          >
            再加一件
          </button>
          <p className="type-caption leading-4 text-idpxyz-textMuted mt-2">一票运单至少一件包裹;整票一起受理或拒绝,不会只收一部分。</p>
        </Section>

        <Section title={objectNouns.goodsDetails}>
          <GoodsLinesEditor
            lines={goods.lines}
            contentCategory={goods.contentCategory}
            contentCategoryNote={goods.contentCategoryNote}
            errors={errors}
            onChangeLine={setGoodsLine}
            onAddLine={() => setGoods((current) => ({ ...current, lines: [...current.lines, { ...emptyGoodsLine }] }))}
            onRemoveLine={removeGoodsLine}
            onChangeCategory={(value) => setGoods((current) => ({ ...current, contentCategory: value }))}
            onChangeCategoryNote={(value) => setGoods((current) => ({ ...current, contentCategoryNote: value }))}
          />
          {parcels.length > 1 ? (
            <div className="mt-4 space-y-3">
              <label className="flex items-center gap-2 type-body text-idpxyz-text">
                <input
                  type="checkbox"
                  checked={goods.reportPacking}
                  onChange={(event) => setGoods((current) => ({ ...current, reportPacking: event.target.checked }))}
                />
                报每件装了哪几行
              </label>
              <p className="type-caption leading-4 text-idpxyz-textMuted">
                不报就是整票一份清单,只有发票没有箱单时就这样交。报就每件都报、每行各件加起来等于这一行的数量。
              </p>
              {goods.reportPacking ? (
                <PackingMatrixEditor
                  lines={goods.lines}
                  boxNames={parcels.map((parcel, index) => parcel.customerParcelReference.trim() || `第 ${index + 1} 件`)}
                  matrix={goods.packing}
                  onChange={(packing) => setGoods((current) => ({ ...current, packing }))}
                />
              ) : null}
            </div>
          ) : null}
        </Section>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={pending}
            onClick={handleSubmit}
            className="rounded border border-idpxyz-accent px-4 py-2 type-value font-bold text-idpxyz-accent hover:bg-idpxyz-hover disabled:opacity-50"
          >
            {pending ? pendingText('提交') : '提交运单'}
          </button>
          {errorCount > 0 ? <span className="type-body text-idpxyz-textBright">还有 {errorCount} 处没填好,已在字段旁标出。</span> : null}
        </div>

        <ResultPanel result={result} pending={pending} renderOutcome={(body, status) => <SubmitOutcomeCard body={body} status={status} />} />
      </div>
    </div>
  );
}

function PartyFields({
  side,
  title,
  head,
  errors,
  onChange,
}: {
  side: PartySide;
  title: string;
  head: HeadFormState;
  errors: Record<string, string>;
  onChange: (field: keyof HeadFormState) => (value: string) => void;
}) {
  const bind = (field: PartyField) => ({
    className: inputClass,
    value: head[partyKey(side, field)],
    onChange: (event: { target: { value: string } }) => onChange(partyKey(side, field))(event.target.value),
  });
  const error = (field: PartyField) => errors[partyKey(side, field)];
  // 国家认出来之后，邮编与省州对着当地的写法提醒一句；都不拦提交，哪几格必填仍由服务产品定。
  const rules = useAddressRules(head[partyKey(side, 'CountryCode')]);
  const reminders = addressReminders(
    { countryCode: head[partyKey(side, 'CountryCode')], postalCode: head[partyKey(side, 'PostalCode')], region: head[partyKey(side, 'Region')] },
    rules,
  );
  const regionListId = useId();
  return (
    <div className="space-y-3">
      <p className="type-value font-bold text-idpxyz-textBright">{title}</p>
      <Field label={`${title}方`} required error={error('Relation')} hint="公司、店铺或个人,照客户的说法填。">
        <input {...bind('Relation')} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="联系人" error={error('Name')}>
          <input {...bind('Name')} autoComplete="off" />
        </Field>
        <Field label="电话" error={error('Phone')}>
          <input {...bind('Phone')} inputMode="tel" autoComplete="off" placeholder={reminders.phonePlaceholder} />
        </Field>
        <Field label="国家或地区" error={error('CountryCode')} hint={reminders.countryName} remind={reminders.country}>
          <input {...bind('CountryCode')} placeholder="两位代码,如 SG" />
        </Field>
        <Field label="邮编" error={error('PostalCode')} remind={reminders.postal}>
          <input {...bind('PostalCode')} />
        </Field>
        <Field label={reminders.regionWord ?? '省或州'} error={error('Region')} remind={reminders.region}>
          <input {...bind('Region')} list={regionListId} autoComplete="off" />
          <SubdivisionOptions id={regionListId} rows={rules.subdivisions} />
        </Field>
        <Field label="城市" error={error('City')}>
          <input {...bind('City')} />
        </Field>
      </div>
      <Field label="街道地址" required error={error('Address')}>
        <textarea {...bind('Address')} className={`${inputClass} min-h-[56px]`} />
      </Field>
      {side === 'recipient' ? (
        <Field label="收件地址性质" hint="美国等地派送住宅地址要加收附加费;不填时这类价格算不出,运单不会因此被拒。">
          <select
            className={inputClass}
            value={head.recipientAddressNature}
            onChange={(event) => onChange('recipientAddressNature')(event.target.value)}
          >
            <option value="">不填</option>
            <option value="COMMERCIAL">商业地址</option>
            <option value="RESIDENTIAL">住宅地址</option>
          </select>
        </Field>
      ) : null}
    </div>
  );
}

function ParcelCard({
  index,
  parcel,
  errors,
  onChange,
  onRemove,
  removable,
}: {
  index: number;
  parcel: ParcelFormState;
  errors: Record<string, string>;
  onChange: (index: number, field: keyof ParcelFormState) => (value: string) => void;
  onRemove: () => void;
  removable: boolean;
}) {
  const error = (field: string) => errors[`p${index}.${field}`];
  const bind = (field: keyof ParcelFormState) => ({
    className: inputClass,
    value: parcel[field],
    onChange: (event: { target: { value: string } }) => onChange(index, field)(event.target.value),
  });

  return (
    <div className="rounded border border-idpxyz-border p-3">
      <div className="flex items-center justify-between mb-3">
        <span className="type-value font-bold text-idpxyz-textBright">第 {index + 1} 件</span>
        <button
          type="button"
          disabled={!removable}
          onClick={onRemove}
          title={removable ? undefined : '至少要有一件包裹'}
          aria-label={`去掉第 ${index + 1} 件`}
          className="rounded border border-idpxyz-border px-2 py-1 type-caption text-idpxyz-textMuted hover:bg-idpxyz-hover disabled:opacity-40"
        >
          去掉这件
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="客户包裹号" required error={error('customerParcelReference')} hint="客户给这件包裹的编号。">
          <input {...bind('customerParcelReference')} />
        </Field>
      </div>

      <p className="type-body text-idpxyz-textMuted mt-3 mb-2">重量与尺寸</p>
      <div className="grid grid-cols-4 gap-3">
        <Field label="毛重" required error={error('declaredWeightValue')} hint="照客户报的填,如 1.50。">
          <input {...bind('declaredWeightValue')} inputMode="decimal" />
        </Field>
        <Field label="重量单位" required error={error('declaredWeightUnit')}>
          <input {...bind('declaredWeightUnit')} placeholder="如 KG" />
        </Field>
      </div>
      <div className="grid grid-cols-4 gap-3 mt-2">
        <Field label="长" error={error('declaredLength')}>
          <input {...bind('declaredLength')} inputMode="decimal" />
        </Field>
        <Field label="宽" error={error('declaredWidth')}>
          <input {...bind('declaredWidth')} inputMode="decimal" />
        </Field>
        <Field label="高" error={error('declaredHeight')}>
          <input {...bind('declaredHeight')} inputMode="decimal" />
        </Field>
        <Field label="尺寸单位" error={error('declaredDimensionsUnit')}>
          <input {...bind('declaredDimensionsUnit')} placeholder="如 CM" />
        </Field>
      </div>
      <p className="type-caption leading-4 text-idpxyz-textMuted mt-1">尺寸可以不填;填就长、宽、高和单位一起填。</p>

      <div className="grid grid-cols-2 gap-3 mt-3">
        <Field label="备注" error={error('serviceNotes')}>
          <input {...bind('serviceNotes')} />
        </Field>
      </div>
    </div>
  );
}
