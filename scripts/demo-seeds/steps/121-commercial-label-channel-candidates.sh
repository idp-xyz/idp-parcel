echo "== 面单渠道产品的渠道候选（演示租户合成采用，证据只记 S） =="
# 映射 SYN-MAP-CN-SG-LABEL-01 的修订 2：这件产品可走两个渠道产品——平邮 SYN-CHANNEL-LABEL-GROUND-01 与优先
# SYN-CHANNEL-LABEL-PRIORITY-01。修订 1（117 那一节）的渠道是空的，择优装不出候选。哪几个渠道可选是租户取值，这里登的是
# 演示租户的取值；每个候选走哪个账号、按哪版协议、用哪张成本卡，由 520 那一节登在渠道择优取数登记上。
# 两个渠道产品先在同一批里登：都由干线承运方卖，与 520 取数指的供应商协议同一个供应商。
# 排在 117 之后：修订号接着那一节登的修订 1。
"$BIN/parcel-commercial" register-products -input "$SEEDS/commercial/register-products-label-channels.json"
