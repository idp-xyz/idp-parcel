echo "== 按产品圈的线路登记（network-routing：只给 FBA 头程产品用的直飞线） =="
# 线路的适用范围登一个服务产品编码时，只有采用这个产品的委托把它算进候选（dox/contexts/network-routing.md「选路」）。
# 这一节给 FBA 头程产品 SYN-PROD-CN-SG-FBA 登一条上海枢纽直飞新加坡枢纽、再到末端的线路：申报 FBA 产品的委托在它与
# 采用的三段干线之间比价，别的产品的委托照旧只看得见那条干线。路由策略不另登——没有指名 FBA 产品的策略，取服务目的
# 通用的那一份。四份都是演示租户的租户取值（合成，证据只记 S），不随参考配置发；放在 data/network-fba-line/ 而不是
# data/network/ 的理由同 205 一节。复用已采用的上海枢纽、新加坡枢纽、末端站与连接 SYN-CONN-SIN-LM，所以排在 200 之后。
#
# 直飞连接：上海枢纽 → 新加坡枢纽，不经深圳口岸。
"$BIN/parcel-network-register" -kind connection -file "$SEEDS/network-fba-line/01-conn-sha-sin-v1.json"
# 直飞连接的衔接缓冲：没登它，这一段的计划窗口没有长度，候选得不到时间投影。
"$BIN/parcel-network-register" -kind service-calendar -file "$SEEDS/network-fba-line/02-calendar-conn-sha-sin-v1.json"
# 线路：两段，适用范围只登 FBA 产品；两段的成本依据都引演示那张 BUY 成本卡，所以同一件包裹它比三段干线少算一段。
"$BIN/parcel-network-register" -kind line -file "$SEEDS/network-fba-line/03-line-cn-sg-fba-v1.json"
# 段计价区域：照 200 一节的写法每段登 Z1。成本卡绑了分区目录，区由邮编路线读出，这两行同样只作登记那一路的演示行。
"$BIN/parcel-network-register" -kind leg-pricing-zone -file "$SEEDS/network-fba-line/04-leg-pricing-zones-cn-sg-fba-v1.json"
