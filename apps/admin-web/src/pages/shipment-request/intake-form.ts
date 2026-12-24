// 新建运单一张表单的全部逻辑：格、校验、发出去的草案、照旧的一票带出来。送到收件人与送平台仓是同一种委托，差的只是收件是谁、
// 多不多平台货件那几格（dox/contexts/parcel-shipment.md「平台货件」）。校验只拦服务端必拒的形状；哪几格非报不可由服务产品的
// 接单规则说，缺了运单停在待受理，不在这里拦。
import { inUnit, offeredUnit, unitOf } from '../pricing/measure-units';
import type { AddressPlaceRecord, DeclaredParcelDraft, GoodsCellView, OnBehalfShipmentRequestDraft, ShipmentRequestDetail } from './api';
import { duplicatedAt, positiveDecimal, requestEffectiveAtOf } from './form-shapes';
import { emptyGoodsLine, goodsDraftOfLines, isBlankGoodsLine, validateGoodsLines, type GoodsLineForm } from './goods-form';
import type { PasteColumn } from './grid-paste';
import { packingDraftsOf, packingErrorsOf, packingFilled, type PackingMatrix } from './packing-form';

export interface PartyForm {
  company: string;
  name: string;
  phone: string;
  country: string;
  postal: string;
  region: string;
  city: string;
  address: string;
}
export interface PieceForm {
  number: string;
  boxLabel: string;
  weight: string;
  length: string;
  width: string;
  height: string;
  notes: string;
}
export interface IntakeForm {
  customer: string;
  original: string;
  reference: string;
  product: string;
  startsAt: string;
  sender: PartyForm;
  recipient: PartyForm;
  nature: '' | 'COMMERCIAL' | 'RESIDENTIAL';
  /** 送平台仓：收件方填仓代码，多平台货件三格与每件的箱标号。切回来时这几格不发出去。 */
  toWarehouse: boolean;
  platform: string;
  shipmentId: string;
  referenceId: string;
  /** 重量、尺寸、币种与净重的单位整票一个：一票里混着两种单位的单子没有。 */
  weightUnit: string;
  sizeUnit: string;
  pieces: PieceForm[];
  currency: string;
  netWeightUnit: string;
  category: string;
  categoryNote: string;
  goods: GoodsLineForm[];
  /** 报不报每件装了哪几行。 */
  packed: boolean;
  packing: PackingMatrix;
}

export const emptyParty: PartyForm = { company: '', name: '', phone: '', country: '', postal: '', region: '', city: '', address: '' };
export const emptyPiece: PieceForm = { number: '', boxLabel: '', weight: '', length: '', width: '', height: '', notes: '' };
export const emptyIntake: IntakeForm = {
  customer: '',
  original: '',
  reference: '',
  product: '',
  startsAt: '',
  sender: emptyParty,
  recipient: emptyParty,
  nature: '',
  toWarehouse: false,
  platform: '',
  shipmentId: '',
  referenceId: '',
  weightUnit: 'KG',
  sizeUnit: 'CM',
  pieces: [emptyPiece],
  currency: '',
  netWeightUnit: 'KG',
  category: '',
  categoryNote: '',
  goods: [emptyGoodsLine],
  packed: false,
  packing: [],
};

/** 录完一票接着录下一票：同一个客户、寄件人、产品与单位多半不变，留着；别的清空。 */
export function nextIntake(form: IntakeForm): IntakeForm {
  const { customer, product, sender, toWarehouse, platform, weightUnit, sizeUnit, currency, netWeightUnit, category, categoryNote } = form;
  return { ...emptyIntake, customer, product, sender, toWarehouse, platform, weightUnit, sizeUnit, currency, netWeightUnit, category, categoryNote };
}

/**
 * 换了客户，上一家客户留下来的就不能跟着：寄件人清掉，币种、单位与内件性质换回平常的。人自己改过的留着；表里已经有数的单位
 * 也留着，换了那几个数就变了意思。产品只列这个客户接得了的，一律重选。
 */
export function withCustomer(form: IntakeForm, carried: IntakeForm, customer: string): IntakeForm {
  if (customer === form.customer) return form;
  const next: IntakeForm = { ...form, customer, product: '' };
  if (carried.sender.address && form.sender.address === carried.sender.address) next.sender = emptyParty;
  const back = (...keys: ('currency' | 'category' | 'categoryNote' | 'weightUnit' | 'sizeUnit' | 'netWeightUnit')[]) => {
    for (const key of keys) if (form[key] === carried[key]) next[key] = emptyIntake[key];
  };
  if (form.goods.every(isBlankGoodsLine)) back('category', 'categoryNote');
  if (form.pieces.every((piece) => !piece.weight.trim())) back('weightUnit');
  if (form.pieces.every((piece) => !piece.length.trim() && !piece.width.trim() && !piece.height.trim())) back('sizeUnit');
  if (form.goods.every((line) => !line.unitValue.trim() && !line.lineValue.trim())) back('currency');
  if (form.goods.every((line) => !line.netWeight.trim())) back('netWeightUnit');
  return next;
}

const row = (value: object) => JSON.stringify(value);
/** 这一件还等着填：什么都没写，或者是照旧票带出来的重量尺寸、一格没动过。单件时的号是跟着客户单号自动填的，不算写过。 */
export const freshPiece = (form: IntakeForm, carried: IntakeForm) => {
  const old = new Set(carried.pieces.map((piece) => row({ ...piece, number: '' })));
  return (piece: PieceForm) => (!piece.number.trim() || (form.pieces.length === 1 && piece.number === form.reference.trim())) && (row({ ...piece, number: '' }) === row(emptyPiece) || old.has(row({ ...piece, number: '' })));
};
export const freshLine = (carried: IntakeForm) => {
  const old = new Set(carried.goods.map(row));
  return (line: GoodsLineForm) => isBlankGoodsLine(line) || old.has(row(line));
};

const said = (cell: GoodsCellView | undefined) => cell?.value ?? '';

/** 运单上的一个地址落到表单的格里。运单上查不回寄件方与收件方那两格，用联系人顶上。 */
export const partyOf = (place: AddressPlaceRecord | undefined): PartyForm => ({
  company: '',
  name: place?.contactName ?? '',
  phone: place?.contactPhone ?? '',
  country: place?.countryCode ?? '',
  postal: place?.postalCode ?? '',
  region: place?.region ?? '',
  city: place?.city ?? '',
  address: place?.addressLine ?? '',
});

/** 旧票上各件写着不同单位的，换成头一个写着的那一个；换不精确的空着，点名让人补。 */
function inOne(values: readonly { value: string; unit?: string }[], fallback: string) {
  const known = values.map(({ value, unit = '' }) => ({ value, unit: unitOf(unit) ?? unit }));
  const first = known.find(({ value, unit }) => value && unit)?.unit;
  const unit = first ? offeredUnit(first) : fallback;
  const lost: number[] = [];
  const turned = known.map((each, at) => {
    const value = !each.value || !each.unit ? each.value : inUnit(each.value, each.unit, unit);
    if (value === null) lost.push(at + 1);
    return value ?? '';
  });
  return { unit, values: turned, lost };
}

/**
 * 照已有的一票再录一票。号一律不带：客户单号、包裹号、平台货件号与箱标号都是那一票自己的，原件也要换成这一次的。整票只能按一种单位、
 * 一种币种记，旧票上混着写又换不成一样的格空着，`lost` 逐样点名。
 */
export function intakeLike(view: ShipmentRequestDetail): { form: IntakeForm; lost: string[] } {
  const nature = view.destination?.addressNature;
  const parcels = view.declaredParcels;
  const weights = inOne(parcels.map((parcel) => ({ value: parcel.declaredWeightValue ?? '', unit: parcel.declaredWeightUnit })), emptyIntake.weightUnit);
  const side = (field: 'length' | 'width' | 'height') => inOne(parcels.map(({ dimensions }) => ({ value: dimensions?.[field] ?? '', unit: dimensions?.unit })), emptyIntake.sizeUnit);
  const [length, width, height] = [side('length'), side('width'), side('height')];
  const lines = view.goods?.lines ?? [];
  const nets = inOne(lines.map((line) => ({ value: said(line.netWeight), unit: said(line.netWeightUnit) })), emptyIntake.netWeightUnit);
  const currency = lines.map((line) => said(line.currency)).find(Boolean) ?? '';
  const priced = (at: number) => !said(lines[at].currency) || said(lines[at].currency) === currency;
  const goods = lines.map<GoodsLineForm>((line, at) => ({
    ...emptyGoodsLine,
    descriptionZh: line.descriptions?.find((each) => each.lang === 'zh')?.text.value ?? '',
    descriptionEn: line.descriptions?.find((each) => each.lang === 'en')?.text.value ?? '',
    quantity: said(line.quantity),
    unit: said(line.unit),
    unitValue: priced(at) ? said(line.unitValue) : '',
    lineValue: priced(at) ? said(line.lineValue) : '',
    netWeight: nets.values[at],
    originCountry: said(line.originCountry),
    exportCode: said(line.commodityCodes?.find((each) => each.side === 'EXPORT')?.code),
    importCode: said(line.commodityCodes?.find((each) => each.side === 'IMPORT')?.code),
    sku: said(line.sku),
  }));
  const dear = lines.flatMap((line, at) => (!priced(at) && (said(line.unitValue) || said(line.lineValue)) ? [at + 1] : []));
  const lost = [
    weights.lost.length ? `第 ${weights.lost.join('、')} 件的重量不是按 ${weights.unit} 报的` : '',
    length.lost.length ? `第 ${length.lost.join('、')} 件的尺寸不是按 ${length.unit} 报的` : '',
    nets.lost.length ? `第 ${nets.lost.join('、')} 行货的净重不是按 ${nets.unit} 报的` : '',
    dear.length ? `第 ${dear.join('、')} 行货的价不是按 ${currency} 报的` : '',
  ].filter(Boolean);
  return {
    lost,
    form: {
      ...emptyIntake,
      customer: view.customerAccountId,
      product: view.requestedServiceProduct ?? '',
      sender: partyOf(view.origin),
      recipient: partyOf(view.destination),
      nature: nature === 'COMMERCIAL' || nature === 'RESIDENTIAL' ? nature : '',
      toWarehouse: view.platformShipment !== undefined,
      platform: view.platformShipment?.platform ?? '',
      weightUnit: weights.unit,
      sizeUnit: length.unit,
      pieces: parcels.map((_, at) => ({ ...emptyPiece, weight: weights.values[at], length: length.values[at], width: width.values[at], height: height.values[at] })),
      currency,
      netWeightUnit: nets.unit,
      category: view.goods?.contentCategory ?? '',
      categoryNote: said(view.goods?.contentCategoryNote),
      goods: goods.length ? goods : [emptyGoodsLine],
    },
  };
}

export type Problems = Record<string, string>;
const missing = '请填写';

/** 只有一件的普通票，装箱没什么可报；送平台仓的一箱也要报，货都在那一箱里，不用逐格填。 */
export const mayPack = (form: IntakeForm) => form.pieces.length > 1 || form.toWarehouse;
const packs = (form: IntakeForm) => form.packed && mayPack(form);
const matrixOf = (form: IntakeForm): PackingMatrix => (form.pieces.length === 1 ? [form.goods.map((line) => line.quantity)] : form.packing);

/** 还没填好的格，照屏上从上到下的次序；键就是格子的 `data-field`。 */
export function intakeProblems(form: IntakeForm, zone?: string): Problems {
  const found: Problems = {};
  const need = (key: string, value: string, why = missing) => {
    if (!value.trim()) found[key] = why;
  };
  need('customer', form.customer, '选客户');
  need('reference', form.reference);
  need('product', form.product);
  need('original', form.original, '填原件的编号，没有原件录不了');
  if (requestEffectiveAtOf(form.startsAt, zone) === null) found.startsAt = '日期和时刻要填全';

  const party = (side: 'sender' | 'recipient', warehouse: boolean) => {
    const { company, name, address, country } = form[side];
    if (warehouse) need(`${side}.company`, company, '填仓代码');
    else if (!company.trim() && !name.trim()) found[`${side}.name`] = '联系人和公司至少填一个';
    if (side === 'recipient') need('recipient.country', country, '选国家');
    need(`${side}.address`, address);
  };
  party('sender', false);
  if (form.toWarehouse) {
    // 平台与货件号同在同缺，报了箱标号就要有货件：服务端按这一对认货件。
    const labelled = form.pieces.some((piece) => piece.boxLabel.trim());
    if (labelled || [form.platform, form.shipmentId, form.referenceId].some((value) => value.trim())) {
      need('platform', form.platform, '和货件号一起填');
      need('shipmentId', form.shipmentId, labelled ? '报了箱标号就要填' : '和平台一起填');
    }
  }
  party('recipient', form.toWarehouse);

  form.pieces.forEach((piece, at) => {
    const key = (field: keyof PieceForm) => `piece.${at}.${field}`;
    need(key('number'), piece.number, '包裹号没填');
    if (!piece.weight.trim()) found[key('weight')] = '毛重没填';
    else if (!positiveDecimal(piece.weight.trim())) found[key('weight')] = '毛重要是大于 0 的数';
    const sides = [
      ['length', '长'],
      ['width', '宽'],
      ['height', '高'],
    ] as const;
    const some = sides.some(([field]) => piece[field].trim());
    for (const [field, word] of sides) {
      const value = piece[field].trim();
      if (value && !positiveDecimal(value)) found[key(field)] = `${word}要是大于 0 的数`;
      else if (some && !value) found[key(field)] = `${word}没填，长宽高要一起填`;
    }
  });
  for (const at of duplicatedAt(form.pieces.map((piece) => piece.number))) found[`piece.${at}.number`] = '包裹号重了';
  if (form.toWarehouse) for (const at of duplicatedAt(form.pieces.map((piece) => piece.boxLabel))) found[`piece.${at}.boxLabel`] = '箱标号重了';

  for (const [key, why] of Object.entries(validateGoodsLines(form.goods, form.category))) found[key === 'contentCategory' ? 'category' : key.replace(/^g(\d+)\./, 'goods.$1.')] = why;
  if (!form.currency && form.goods.some((line) => line.unitValue.trim() || line.lineValue.trim())) found.currency = '填了价就要选币种';
  if (packs(form)) {
    const what = form.toWarehouse ? '箱' : '件';
    // 勾了却一格没分：照「没分」录进去就和勾着的意思相反，说出来由人定。
    const matrix = matrixOf(form);
    const why = packingFilled(form.goods, matrix, form.pieces.length)
      ? packingErrorsOf(form.goods, matrix, form.pieces.length, what).packing
      : form.pieces.length === 1
        ? '货物明细里填了数量才报得了装箱'
        : `还没分到每${what}，不分就把上面的勾去掉`;
    if (why) found.packing = why;
  }
  return found;
}

/** 组装发出去的草案。先过 intakeProblems。没填的可选格整键缺席：「没报」和「报了空」在服务端是两种内容。 */
export function intakeDraft(form: IntakeForm, zone?: string): OnBehalfShipmentRequestDraft {
  const given = (value: string) => value.trim() || undefined;
  const packing = packs(form) ? packingDraftsOf(form.goods, matrixOf(form), form.pieces.length) : undefined;
  const goods = form.goods.map((line) =>
    isBlankGoodsLine(line) ? line : { ...line, currency: line.unitValue.trim() || line.lineValue.trim() ? form.currency : '', netWeightUnit: line.netWeight.trim() ? form.netWeightUnit : '' },
  );
  const { sender, recipient } = form;
  const reference = form.reference.trim();
  const draft: OnBehalfShipmentRequestDraft = {
    // 判重的键用客户单号：同一个客户的同一张单再录一次，服务端认得出是同一票，不建第二票。
    accessRequestId: reference,
    customerAccountId: form.customer.trim(),
    original: form.original.trim(),
    customerShipmentReference: reference,
    requestedServiceProduct: form.product.trim(),
    requestEffectiveAt: requestEffectiveAtOf(form.startsAt, zone) ?? undefined,
    senderRelation: sender.company.trim() || sender.name.trim(),
    senderAddress: sender.address.trim(),
    senderName: given(sender.name),
    senderPhone: given(sender.phone),
    senderCity: given(sender.city),
    senderRegion: given(sender.region),
    senderPostalCode: given(sender.postal),
    senderCountryCode: given(sender.country),
    recipientRelation: recipient.company.trim() || recipient.name.trim(),
    recipientAddress: recipient.address.trim(),
    recipientName: given(recipient.name),
    recipientPhone: given(recipient.phone),
    recipientCity: given(recipient.city),
    recipientRegion: given(recipient.region),
    recipientPostalCode: given(recipient.postal),
    recipientCountryCode: given(recipient.country),
    recipientAddressNature: form.nature || undefined,
    // 目的范围就是送到哪个国家，不另问一遍。
    destinationServiceScope: recipient.country.trim(),
    parcels: form.pieces.map<DeclaredParcelDraft>((piece, at) => {
      const sized = piece.length.trim() !== '';
      return {
        customerParcelReference: piece.number.trim(),
        declaredWeightValue: piece.weight.trim(),
        declaredWeightUnit: form.weightUnit,
        declaredLength: given(piece.length),
        declaredWidth: given(piece.width),
        declaredHeight: given(piece.height),
        declaredDimensionsUnit: sized ? form.sizeUnit : undefined,
        serviceNotes: given(piece.notes),
        ...(form.toWarehouse && piece.boxLabel.trim() ? { platformBoxLabel: piece.boxLabel.trim() } : {}),
        ...(packing ? { packing: packing[at] } : {}),
      };
    }),
    goods: goodsDraftOfLines(goods, form.category, form.categoryNote),
  };
  if (form.toWarehouse && form.platform.trim() && form.shipmentId.trim()) {
    draft.platformShipment = { platform: form.platform.trim(), shipmentId: form.shipmentId.trim(), ...(form.referenceId.trim() ? { referenceId: form.referenceId.trim() } : {}) };
  }
  return draft;
}

export const pieceColumns: readonly PasteColumn<keyof PieceForm>[] = [
  { key: 'number', leads: true, names: ['客户包裹号', '包裹号', '件号', '箱号', '客户箱号', '箱唛', '纸箱编号', 'parcel no', 'carton no', 'ctn no', 'box no'] },
  { key: 'boxLabel', leads: true, names: ['平台箱标号', '箱标号', 'FBA箱号', 'FBA箱标', 'fba box id', 'box label'] },
  { key: 'weight', number: true, measure: 'weight', names: ['毛重', '重量', '单箱毛重', '单件毛重', '实重', 'g.w.', 'gross weight', 'weight'] },
  { key: 'length', number: true, measure: 'size', names: ['长', '长度', 'length', 'l'] },
  { key: 'width', number: true, measure: 'size', names: ['宽', '宽度', 'width', 'w'] },
  { key: 'height', number: true, measure: 'size', names: ['高', '高度', 'height', 'h'] },
  { key: 'notes', names: ['备注', '说明', 'remark', 'remarks', 'notes'] },
];

export type GoodsKey = Exclude<keyof GoodsLineForm, 'currency' | 'netWeightUnit'>;
export const goodsColumns: readonly PasteColumn<GoodsKey>[] = [
  { key: 'descriptionZh', leads: true, names: ['中文品名', '品名', '货物名称', '商品名称'] },
  { key: 'descriptionEn', leads: true, names: ['英文品名', '英文名称', 'description', 'description of goods'] },
  { key: 'quantity', number: true, names: ['数量', 'qty', 'quantity'] },
  { key: 'unit', names: ['单位', 'unit'] },
  { key: 'unitValue', number: true, measure: 'money', names: ['单价', '申报单价', 'unit price', 'unit value'] },
  { key: 'lineValue', number: true, measure: 'money', names: ['总价', '行总价', '金额', '申报总价', 'amount', 'total value'] },
  { key: 'netWeight', number: true, measure: 'weight', names: ['净重', 'n.w.', 'net weight'] },
  { key: 'originCountry', names: ['原产国', '产地', 'origin', 'country of origin'] },
  { key: 'exportCode', names: ['出口编码', '出口HS编码', '出口税号', 'HS编码', '海关编码', 'hs code', 'hscode'] },
  { key: 'importCode', names: ['进口编码', '进口HS编码', '进口税号', 'hts code'] },
  { key: 'sku', leads: true, names: ['SKU', '商品编码', '货号'] },
  { key: 'orderPlatform', names: ['销售平台', '平台'] },
  { key: 'orderNumber', names: ['销售订单号', '订单号', 'order no', 'order number'] },
  { key: 'orderLine', names: ['订单行', '订单行号'] },
];

/** 按序号填一列空着的格：第 at 件填「前缀＋(起始＋at)」，补零到 width 位。填过的是照箱上抄的，不动。 */
export function numbered(pieces: readonly PieceForm[], field: 'number' | 'boxLabel', prefix: string, start: number, width: number): PieceForm[] {
  return pieces.map((piece, at) => (piece[field].trim() ? piece : { ...piece, [field]: `${prefix}${String(start + at).padStart(width, '0')}` }));
}

/** 其余各件照头一件：重量与尺寸空着的格填上头一件的，填过的不动。 */
export function likeFirst(pieces: readonly PieceForm[]): PieceForm[] {
  const [first] = pieces;
  return pieces.map((piece) => ({ ...piece, weight: piece.weight || first.weight, length: piece.length || first.length, width: piece.width || first.width, height: piece.height || first.height }));
}

/** 只有一件时它的包裹号跟着客户单号走，人自己改过就不跟。 */
export function withReference(form: IntakeForm, reference: string): IntakeForm {
  const [only] = form.pieces;
  const follows = form.pieces.length === 1 && only.number === form.reference;
  return { ...form, reference, pieces: follows ? [{ ...only, number: reference }] : form.pieces };
}
