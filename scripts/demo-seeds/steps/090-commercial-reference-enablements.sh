echo "== 启用范围登记（party-commercial：演示租户启用的国家 / 地区与币种） =="
# 启用范围管住新登记（用户 2026-12-03 定）：注册号类型、法人、往来单位与两种资料、结算政策、服务区域覆盖、价卡与金额参考序列、
# 结算账户等三本结算册、仓的地址、商品申报资料、代收分户账里出现的国家 / 地区与币种，登记那一刻得是本租户启用着的；没登记过与已停用同样不收。启用哪些是租户取值、
# 产品不给默认，所以演示租户要先把后面各节用到的启用上：国家 CN、DE、HK、SG、US，币种 CNY、HKD、SGD、USD。合成取值，证据只记 S。
# 排在 100 之前：那一节头一批要登的注册号类型目录就按国家过这道门，网络、计价、结算各节也都排在它后面。重灌同一份答已有结果。
"$BIN/parcel-commercial" register-reference-enablements \
  -input "$SEEDS/commercial/register-reference-enablements.json"
