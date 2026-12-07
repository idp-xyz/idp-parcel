package domain

// 本文件是评价解释（「怎么算的」）里的中文用词。解释给运营对着价卡逐条核，所以码一律换成人读的词；标识、数值与单位
// 符号原样保留，读的人才对得回卡上那一格。解释不进语义摘要，改用词不动任何评价的摘要与重放。
// 问题项的文字进语义摘要，不在这里改；界面按问题码另给中文。

func wordFor(words map[string]string, code string) string {
	if word, found := words[code]; found {
		return word
	}
	return code
}

var featureSourceWords = map[string]string{
	string(FeatureActualWeight):      "实重",
	string(FeatureVolumetricWeight):  "体积重",
	string(FeatureChargeableWeight):  "计费重",
	string(FeatureLongestSide):       "最长边",
	string(FeatureSecondLongestSide): "次长边",
	string(FeatureLengthAndGirth):    "长加周长",
	string(FeatureVolume):            "体积",
	string(FeatureZone):              "分区",
	string(FeatureAddressType):       "偏远档位",
	string(FeatureAddressNature):     "收件地址性质",
	string(FeatureServiceOption):     "服务选项",
}

var comparisonWords = map[string]string{
	string(ComparisonGreaterThan):        ">",
	string(ComparisonGreaterThanOrEqual): "≥",
	string(ComparisonLessThan):           "<",
	string(ComparisonLessThanOrEqual):    "≤",
	string(ComparisonEquals):             "=",
}

var pricingWeightMethodWords = map[string]string{
	string(PricingWeightMax):        "取实重与体积重较大者",
	string(PricingWeightActualOnly): "只按实重",
}

var roundingModeWords = map[string]string{
	string(RoundingCeiling): "向上进位",
	string(RoundingHalfUp):  "四舍五入",
	string(RoundingNone):    "不进位",
}

var amountRoundingPointWords = map[string]string{
	string(AmountRoundingPerLine):         "逐行",
	string(AmountRoundingAfterConversion): "换算后",
	string(AmountRoundingTotal):           "合计",
}

var seriesKindWords = map[string]string{
	string(ReferenceSeriesFuelRate):        "燃油费率",
	string(ReferenceSeriesExchangeRate):    "汇率",
	string(ReferenceSeriesPublishedAmount): "按期公布金额",
}

var catalogueKindWords = map[string]string{
	string(CatalogueKindZone):       "分区目录",
	string(CatalogueKindRemoteTier): "偏远档位目录",
}

var chargeEffectWords = map[string]string{
	string(ChargeEffectAdd):    "加收",
	string(ChargeEffectDeduct): "扣减",
}

var chargeMethodWords = map[string]string{
	string(ChargeMethodFixedAmount):    "定额",
	string(ChargeMethodTableLookup):    "查表",
	string(ChargeMethodPercentOfBasis): "按基数百分比",
	string(ChargeMethodGreaterOf):      "取较大者",
	string(ChargeMethodSeriesAmount):   "取当期公布金额",
}

var shipmentAggregationWords = map[string]string{
	string(ShipmentWeightTotalsThenDerive): "合计后派生",
	string(ShipmentWeightPerPieceThenSum):  "逐件派生再求和",
	string(ShipmentWeightRoundEachThenSum): "逐件进位再求和",
	string(ShipmentWeightSumThenRoundOnce): "求和后进位一次",
}

var outOfWindowWords = map[string]string{
	string(OutOfWindowNotCharged): "不计收",
	string(OutOfWindowPending):    "待判断",
}

var convertedQuantityWords = map[string]string{
	string(ConvertedActualWeight):          "实重",
	string(ConvertedTotalVolumetricWeight): "合计体积重",
	string(ConvertedDimensions):            "三边",
	string(ConvertedConditionWeight):       "实重",
	string(ConvertedConditionDimensions):   "三边",
}

// Word 是序列种类的中文名，给应用层写解释用。
func (kind ReferenceSeriesKind) Word() string { return wordFor(seriesKindWords, string(kind)) }

// Word 是目录种类的中文名，给应用层写解释用。
func (kind CatalogueKind) Word() string { return wordFor(catalogueKindWords, string(kind)) }
