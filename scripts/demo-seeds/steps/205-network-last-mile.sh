echo "== 单节点网络登记（network-routing：只做尾程的演示线路，一个派送站就是整张网） =="
# 只做尾程的租户不建干线：线路只指名一个节点、不带连接，候选只有一段交付段（dox/contexts/network-routing.md「线路」）。
# 这一节复用演示网络已采用的新加坡末端站与它登了派送时长的日历修订 2，不另建节点，所以排在 200 之后。
# 三份都是演示租户的租户取值（合成，证据只记 S），不随参考配置发；它们放在 data/network-last-mile/ 而不是 data/network/：
# 后者被 cmd/parcel-dispatch 的接线取证整目录登记并钉死「CN→SG 恰一条候选」，本地派送的区域与线路不该混进那条取证。
#
# 本地服务区：覆盖 SG 邮编前缀 73，同一个节点既是收寄节点又是交付节点——单节点线路要成候选，它指名的节点得同时持有
# 一个区域的始发与交付两种角色。前缀与演示动线的收件邮编 018000 错开，CN→SG 那条线路的交付侧覆盖不因此多出一份区域版本。
"$BIN/parcel-network-register" -kind service-area -file "$SEEDS/network-last-mile/01-area-sg-local-v1.json"
# 单节点线路：sole_node 指名末端站；交付段的成本依据挂在段号等于段链长度的那一格（这里是 0），引演示那张 BUY 成本卡。
"$BIN/parcel-network-register" -kind line -file "$SEEDS/network-last-mile/02-line-sg-lm-v1.json"
# 交付段的段计价区域（ADR-0189 决定二）：那张卡绑了分区目录、按邮编路线读区，目录里没有 73→73 的行，所以这一笔交付段
# 的成本如实待判断；要让它出价是租户给分区目录补一行，不在本节。这一行只演示段计价区域也能登在交付段上。
"$BIN/parcel-network-register" -kind leg-pricing-zone -file "$SEEDS/network-last-mile/03-leg-pricing-zones-sg-lm-v1.json"
