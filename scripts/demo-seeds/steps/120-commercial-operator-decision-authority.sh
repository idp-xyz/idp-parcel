echo "== 操作者决定的商业授权：人工复核、主动拒绝、授权处置、受控关闭、重开（演示租户合成采用，证据只记 S） =="
# 每条授权规则各带一条授予：动作 × 产品等级 OPERATION_DECISION_HOLDER，法人 SYN-LE-01、范围 SYN-SCOPE-01，对着两个演示
# 账户的解析键登记行。操作者办这几件事时商业权威按这几条裁定，不登就答授权规则未配置。放不放行是租户取值，这里是演示
# 租户的合成取值，产品不给默认授予。哪个操作者能办仍由接入身份里的运营决定授予管，这一步不碰。
# 单放一份批而不并进首发那份：首发批的逐项回显被受控发布口的测试逐字钉着。
"$BIN/parcel-commercial" publish -input "$SEEDS/commercial/publish-operator-decision-authority.json"
