// 行业参考费用代码库：随产品发布的参考配置，按业务线整理跨境物流常见的收费与成本项目，给租户在「账务 → 费用代码」页上挑选、
// 改名后成批登进自己的目录。来源是公开的承运商附加费表（快递与包裹承运商的 accessorial 清单）、空海运与报关行的常见计费
// 项目和海外仓的报价单，取各家通行的叫法，不照搬哪一家。
//
// 它只是起点：库里的码不会自己进任何租户的目录，用哪些、叫什么由租户定（租户取值）；登进目录之后以目录为准，这里改名不影响已
// 登记的。码一经发布就不改写——已经有租户照它登记，改了码等于另起一个；要换叫法只改参考名称。早先随产品发布的那几个码
// （基础运费、燃油附加费、偏远地区费等）原样收在库里，名称不动。
//
// 本文件是纯数据与纯函数，不依赖别的模块：用语词典 status.ts 的计价费用代码一册由它生成，两处不各写一份。

export interface ChargeCodeLibraryEntry {
  code: string;
  /** 参考名称，纯中文，可以直接登记，也可以先改。 */
  name: string;
  /** 行业里通行的英文叫法，给对照承运商账单与协议的人看。 */
  term: string;
  /** 一句话说什么时候收、通常怎么计。 */
  note: string;
}

export interface ChargeCodeLibraryGroup {
  id: string;
  name: string;
  description: string;
  entries: readonly ChargeCodeLibraryEntry[];
}

const entry = (code: string, name: string, term: string, note: string): ChargeCodeLibraryEntry => ({ code, name, term, note });

export const chargeCodeLibrary: readonly ChargeCodeLibraryGroup[] = [
  {
    id: 'freight',
    name: '运费',
    description: '按重量、件数或体积计的主运费，以及各运输段的运费。',
    entries: [
      entry('BASE_FREIGHT', '基础运费', 'Base freight', '全程一口价的主运费，按计价重量和分区查价表。'),
      entry('REGISTRATION_FEE', '挂号费', 'Registration fee', '跨境小包常见的按件固定费，与按重量的运费一起收。'),
      entry('PICKUP_FEE', '上门揽收费', 'Pickup charge', '到发件人处上门取件，按次或按件。'),
      entry('FIRST_MILE_FREIGHT', '首公里运费', 'First-mile freight', '从发件地或揽收点运到出口集货仓、口岸的国内段。'),
      entry('LINEHAUL_FREIGHT', '干线运费', 'Linehaul freight', '集货仓到目的国分拨中心之间的国际干线，不分空运海运时用它。'),
      entry('AIR_FREIGHT', '空运费', 'Air freight', '国际空运段，按航空计费重量计。'),
      entry('OCEAN_FREIGHT', '海运费', 'Ocean freight', '海运整柜或拼箱段，按柜或按立方米计。'),
      entry('TRUCKING_FREIGHT', '陆运费', 'Trucking freight', '卡车段：口岸转运、跨境陆运或目的国内的干线卡车。'),
      entry('LAST_MILE_FREIGHT', '末端派送费', 'Last-mile delivery', '目的国分拨中心到收件人的派送，尾程承运商收取。'),
      entry('WAREHOUSE_DELIVERY_FEE', '送仓费', 'Fulfillment center delivery', '把备货送进电商平台仓或客户指定仓，常按托或按立方米计。'),
    ],
  },
  {
    id: 'fuel-and-season',
    name: '燃油与时段附加费',
    description: '随公布费率、季节或局势浮动，加在运费上的附加费。',
    entries: [
      entry('FUEL_SURCHARGE', '燃油附加费', 'Fuel surcharge (FSC)', '运费乘当期燃油费率，费率按周或按月公布。'),
      entry('PEAK_SEASON_SURCHARGE', '旺季附加费', 'Peak / demand surcharge', '旺季或运力紧张时段，按件或按重量加收。'),
      entry('BUNKER_ADJUSTMENT_SURCHARGE', '海运燃油附加费', 'Bunker adjustment factor (BAF)', '海运段随船用燃油价格浮动。'),
      entry('CURRENCY_ADJUSTMENT_SURCHARGE', '汇率附加费', 'Currency adjustment factor (CAF)', '运价币种与结算币种之间汇率波动的补偿，常见于海运。'),
      entry('SECURITY_SURCHARGE', '安全附加费', 'Security surcharge', '航空安保成本，按计费重量加收。'),
      entry('EMERGENCY_SITUATION_SURCHARGE', '紧急情况附加费', 'Emergency situation surcharge', '战乱、疫情、灾害使运营成本骤增时承运商临时加收。'),
      entry('WAR_RISK_SURCHARGE', '战争险附加费', 'War risk surcharge', '途经高风险区域的航线或航段加收。'),
    ],
  },
  {
    id: 'delivery-area',
    name: '派送区域附加费',
    description: '按收件或取件地址所在区域加收，通常按邮编查承运商公布的区域表。',
    entries: [
      entry('DELIVERY_AREA_SURCHARGE', '派送区域附加费', 'Delivery area surcharge (DAS)', '偏离主干网的邮编按件加收。'),
      entry('DELIVERY_AREA_EXTENDED_SURCHARGE', '派送区域附加费（扩展区）', 'Delivery area surcharge, extended', '比派送区域更偏的一档邮编，单价更高。'),
      entry('REMOTE_AREA_SURCHARGE', '偏远地区费', 'Remote area surcharge', '海岛、山区等偏远地址加收，常按档位查表。'),
      entry('REMOTE_AREA_EXTENDED_SURCHARGE', '偏远地区费（二档）', 'Remote area surcharge, extended tier', '偏远地区里更高的一档。'),
      entry('REMOTE_AREA_PICKUP_SURCHARGE', '偏远地区揽收费', 'Remote area pickup surcharge', '取件地址在偏远地区时加收。'),
      entry('RESIDENTIAL_SURCHARGE', '住宅附加费', 'Residential surcharge', '收件地址是住宅而非商业地址时按件加收。'),
      entry('ELEVATED_RISK_SURCHARGE', '高风险地区附加费', 'Elevated risk surcharge', '发往或途经安全风险较高的国家地区加收。'),
      entry('RESTRICTED_DESTINATION_SURCHARGE', '受限目的地附加费', 'Restricted destination surcharge', '发往受制裁或管制的目的地，要额外合规处理时加收。'),
    ],
  },
  {
    id: 'package',
    name: '包裹规格附加费',
    description: '包裹尺寸、重量或包装超出承运商标准时加收。',
    entries: [
      entry('OVERSIZE_SURCHARGE', '超尺寸费', 'Oversize / large package surcharge', '最长边、长加周长或体积超过标准时加收。'),
      entry('OVERWEIGHT_SURCHARGE', '超重费', 'Overweight surcharge', '单件实重或计价重量超过门槛时加收。'),
      entry('ADDITIONAL_HANDLING_SURCHARGE', '额外处理费', 'Additional handling surcharge (AHS)', '要人工处理的包裹：边长或重量超限、非纸箱包装、圆柱形等。'),
      entry('NON_STANDARD_PACKAGING_SURCHARGE', '非标包装费', 'Non-standard / non-machinable fee', '上不了自动分拣线的软包、异形、过长过扁包裹。'),
      entry('OVER_MAXIMUM_LIMITS_CHARGE', '超出承运上限费', 'Over maximum limits charge', '超过承运商可承运的最大尺寸或重量仍被收运时的罚费。'),
      entry('NON_STACKABLE_SURCHARGE', '不可堆叠费', 'Non-stackable surcharge', '托盘货或大件声明不可堆叠、多占舱位时加收。'),
    ],
  },
  {
    id: 'special-goods',
    name: '特殊货物附加费',
    description: '带电、危险品、液体粉末等要特殊申报、包装或舱位的货物。',
    entries: [
      entry('BATTERY_SURCHARGE', '带电附加费', 'Lithium battery surcharge', '含锂电池或内置电池的货物，按件或按重量加收。'),
      entry('DANGEROUS_GOODS_SURCHARGE', '危险品附加费', 'Dangerous goods surcharge', '按危险品规则申报运输的货物，按票或按件加收。'),
      entry('SENSITIVE_GOODS_SURCHARGE', '敏感货附加费', 'Sensitive goods surcharge', '液体、膏体、粉末、磁性等要走敏感货渠道的货物。'),
      entry('DRY_ICE_SURCHARGE', '干冰附加费', 'Dry ice surcharge', '用干冰制冷的包裹，按危险品规则申报。'),
      entry('TEMPERATURE_CONTROLLED_SURCHARGE', '温控附加费', 'Temperature-controlled surcharge', '冷藏、冷冻或恒温运输加收。'),
    ],
  },
  {
    id: 'delivery-options',
    name: '派送服务费',
    description: '发件人或收件人选择的派送方式。',
    entries: [
      entry('SIGNATURE_REQUIRED_FEE', '签收服务费', 'Signature required', '要求收件人当面签收。'),
      entry('ADULT_SIGNATURE_FEE', '成年人签收费', 'Adult signature required', '要求成年人出示证件签收，酒类、处方药常用。'),
      entry('SATURDAY_DELIVERY_SURCHARGE', '周末派送附加费', 'Saturday / weekend delivery', '在周六或周日派送。'),
      entry('TIME_DEFINITE_SURCHARGE', '限时派送附加费', 'Time-definite delivery', '承诺在某个时刻之前送达，如上午九点前、中午前。'),
      entry('APPOINTMENT_DELIVERY_FEE', '预约派送费', 'Appointment delivery', '按约定日期和时段派送，送仓或大件常见。'),
      entry('LIFTGATE_FEE', '尾板服务费', 'Liftgate service', '收发地没有装卸平台，要用带尾板的车辆装卸。'),
      entry('INSIDE_DELIVERY_FEE', '入户派送费', 'Inside delivery', '送到室内指定位置，而不是门口。'),
      entry('PROOF_OF_DELIVERY_FEE', '签收回单费', 'Proof of delivery', '提供签收单或签收照片。'),
    ],
  },
  {
    id: 'exceptions',
    name: '异常与改派费',
    description: '派送不成、地址有误或要求变更时产生。',
    entries: [
      entry('ADDRESS_CORRECTION_FEE', '地址更正费', 'Address correction', '地址错误或不全，承运商查到正确地址后改派。'),
      entry('REDELIVERY_FEE', '再次派送费', 'Redelivery', '首次派送失败后再派。'),
      entry('DELIVERY_INTERCEPT_FEE', '拦截改派费', 'Delivery intercept / change', '在途按发件人要求拦截、改地址或改为自提。'),
      entry('RETURN_TO_SENDER_FEE', '退回发件人费', 'Return to sender (RTS)', '无法派送退回发件人，常按原运费计。'),
      entry('DETENTION_STORAGE_FEE', '滞留仓储费', 'Hold / storage fee', '包裹在网点或仓库滞留超过免费期，按天计。'),
      entry('DISPOSAL_FEE', '弃件处理费', 'Abandonment / disposal fee', '收发件人都放弃的包裹按规定销毁或处置。'),
    ],
  },
  {
    id: 'returns',
    name: '退件费',
    description: '逆向物流：收件人退货或运回起运地。',
    entries: [
      entry('RETURN_FREIGHT', '退件运费', 'Return freight', '退回发件人或退货仓的运输费。'),
      entry('RETURN_LABEL_FEE', '退货面单费', 'Return label', '给收件人生成预付退货面单，按张或在使用时计。'),
      entry('RETURNS_PROCESSING_FEE', '退货处理费', 'Returns processing', '退货入仓后的拆包、检验、分级。'),
      entry('RESTOCKING_FEE', '重新上架费', 'Restocking fee', '检验合格的退货重新入库上架。'),
    ],
  },
  {
    id: 'hub-and-terminal',
    name: '集货与口岸操作费',
    description: '集货仓、机场货站、码头的装卸、分拣、打板与单证。',
    entries: [
      entry('HANDLING_FEE', '操作费', 'Handling fee', '集货仓的收货、称重、换单等通用操作，按件或按票。'),
      entry('HUB_SORTING_FEE', '分拣费', 'Sortation fee', '在分拨中心按线路或尾程承运商分拣。'),
      entry('PALLETIZING_FEE', '打板打托费', 'Palletizing / ULD build-up', '按航空板或托盘组装货物。'),
      entry('DECONSOLIDATION_FEE', '拆板分拨费', 'Deconsolidation / break-bulk', '到港后拆板拆箱、按票分拨。'),
      entry('TERMINAL_HANDLING_CHARGE', '场站操作费', 'Terminal handling charge (THC)', '机场货站或码头的装卸与场站服务。'),
      entry('SECURITY_SCREENING_FEE', '安检费', 'Security screening', '空运货物的安检、过机或验磁。'),
      entry('CARGO_RECOVERY_FEE', '提货费', 'Cargo recovery', '从机场货站或码头把到港货物提出来。'),
      entry('DOCUMENTATION_FEE', '文件费', 'Documentation / air waybill fee', '运单、提单等单证的制作与传输。'),
      entry('MANIFEST_FILING_FEE', '舱单申报费', 'Manifest filing (e-manifest)', '向目的国海关提前传输舱单数据。'),
    ],
  },
  {
    id: 'customs',
    name: '报关清关费',
    description: '出口申报、进口清关、查验与代垫税费。',
    entries: [
      entry('EXPORT_DECLARATION_FEE', '出口报关费', 'Export declaration', '起运国出口申报，按票或按报关单计。'),
      entry('CUSTOMS_CLEARANCE', '清关费', 'Import customs clearance', '目的国进口清关，按票、按件或按报关单计。'),
      entry('CUSTOMS_INSPECTION_FEE', '查验费', 'Customs examination', '海关查验、开箱或过机检查，按实际发生。'),
      entry('CUSTOMS_DATA_ENTRY_FEE', '申报录入费', 'Customs data entry', '申报资料不全或是纸质单据、要人工录入时加收。'),
      entry('REGULATORY_AGENCY_FILING_FEE', '监管机构申报费', 'Partner government agency filing', '食品、药品、化妆品等要向海关以外的监管机构另行申报。'),
      entry('CUSTOMS_BOND_FEE', '海关担保费', 'Customs bond', '进口人用担保或保函时按票或按年分摊。'),
      entry('DUTY_TAX_DISBURSEMENT', '代垫税费', 'Duties and taxes disbursed', '替收件人或发件人垫付的关税、进口增值税或消费税，按实际金额转收。'),
      entry('DISBURSEMENT_FEE', '垫付手续费', 'Disbursement / advancement fee', '垫付税费的手续费，常按税额比例并设最低收费。'),
      entry('DUTIES_PAID_SERVICE_FEE', '包税服务费', 'Duties paid (DDP) service fee', '税费由发件人承担、收件人免税收货时的服务费。'),
      entry('CUSTOMS_STORAGE_FEE', '海关监管仓储费', 'Bonded storage', '货物在海关监管仓等待放行期间的仓储费。'),
      entry('CERTIFICATE_OF_ORIGIN_FEE', '产地证费', 'Certificate of origin', '代办原产地证明。'),
    ],
  },
  {
    id: 'value-added',
    name: '增值服务费',
    description: '保价保险、包装、贴标、面单与代收等附加服务。',
    entries: [
      entry('DECLARED_VALUE_CHARGE', '保价费', 'Declared value charge', '提高承运商赔偿上限，按声明价值的比例收取。'),
      entry('CARGO_INSURANCE_PREMIUM', '货运保险费', 'Cargo insurance premium', '向保险人投保的货运险保费。'),
      entry('PACKAGING_FEE', '包装加固费', 'Packaging service', '代为包装、加固或更换外箱。'),
      entry('LABELING_FEE', '贴标换标费', 'Labeling / relabeling', '代贴或更换面单、产品标签、警示标签。'),
      entry('PHOTO_INSPECTION_FEE', '拍照验货费', 'Photo / inspection service', '按要求拍照、清点或检验货物。'),
      entry('LABEL_FEE', '面单费', 'Label fee', '面单渠道按张收取的面单服务费。'),
      entry('COD_FEE', '代收货款手续费', 'Cash on delivery fee', '向收件人代收货款，按金额比例或按票收取。'),
    ],
  },
  {
    id: 'warehouse',
    name: '仓储履约费',
    description: '海外仓、中转仓的入库、仓储、出库与加工。',
    entries: [
      entry('UNLOADING_FEE', '卸货拆柜费', 'Unloading / devanning', '整柜或整车到仓卸货，按柜或按箱计。'),
      entry('RECEIVING_FEE', '入库收货费', 'Receiving fee', '入库点数、上架，按箱、按件或按托计。'),
      entry('STORAGE_FEE', '仓储费', 'Storage fee', '按立方米、托或库位与天数计。'),
      entry('LONG_TERM_STORAGE_FEE', '长期仓储费', 'Long-term storage fee', '库龄超过一定天数后的阶梯仓储费。'),
      entry('PICK_AND_PACK_FEE', '拣货打包费', 'Pick and pack', '按订单拣货、包装，常按单加按件。'),
      entry('ORDER_HANDLING_FEE', '订单处理费', 'Order handling', '每张出库单的处理费。'),
      entry('PACKAGING_MATERIAL_FEE', '包材费', 'Packaging materials', '纸箱、气泡袋、填充物等耗材。'),
      entry('KITTING_FEE', '组套加工费', 'Kitting / assembly', '把多件商品组成一套，或做简单加工。'),
      entry('INVENTORY_COUNT_FEE', '盘点费', 'Inventory count', '按要求做循环盘点或全盘。'),
      entry('STOCK_TRANSFER_FEE', '调拨费', 'Stock transfer', '在仓库之间或库位之间调拨库存。'),
    ],
  },
  {
    id: 'discount',
    name: '折扣',
    description: '从运费或附加费里减去的金额，价卡上用「减」方向的费用行。',
    entries: [
      entry('VOLUME_DISCOUNT', '量价折扣', 'Volume discount', '按货量阶梯给的折扣。'),
      entry('PROMOTIONAL_DISCOUNT', '促销折扣', 'Promotional discount', '限时或活动折扣。'),
    ],
  },
];

/**
 * 不再推荐、但已有价卡在用的码的参考名称：参考库里不列（免得一种费用两个码），名称照旧认得。住宅派送费与住宅附加费是同一种费用，
 * 库里留后者。
 */
const retiredReferenceNames: Readonly<Record<string, string>> = {
  RESIDENTIAL_DELIVERY_SURCHARGE: '住宅派送费',
};

/** 引擎自己出的两种费用行（总额下限的补足、上限的冲减）：每个租户的目录里都有，不用挑。 */
const builtInReferenceNames: Readonly<Record<string, string>> = {
  MINIMUM_CHARGE: '最低收费',
  MAXIMUM_CHARGE: '最高收费',
};

const byCode = new Map(chargeCodeLibrary.flatMap((group) => group.entries.map((item) => [item.code, item] as const)));

export function chargeCodeLibraryEntry(code: string): ChargeCodeLibraryEntry | undefined {
  return byCode.get(code);
}

/** 码 → 参考名称：参考库、已不推荐但在用的、内置两种。用语词典的计价费用代码一册就是它。 */
export function referenceChargeCodeNames(): Record<string, string> {
  return {
    ...Object.fromEntries(chargeCodeLibrary.flatMap((group) => group.entries.map((item) => [item.code, item.name]))),
    ...retiredReferenceNames,
    ...builtInReferenceNames,
  };
}
