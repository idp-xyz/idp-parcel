echo "== 快递接单规则包重发：不绑合同，作产品默认 =="
# SYN-RULEPKG-01 v1 的正文适用性绑在 SYN-CONTRACT-01 上。接单规则包先找合同层、绑在别的合同上的两层都不进（规则句见
# dox/contexts/party-commercial.md），于是同一范围里另几位客户（SYN-ACCOUNT-02、-21、-22、-23）的委托在可达性判断答无适用
# 依据、停在受理之前，demo-run 的 60 与 75 两段等不到已接受。v2 照 v1 原样、只去掉合同那一维，成了快递产品的默认规则包：
# 各位客户的合同层都没有候选，回落到它；那几份合同指名的也正是这个对象，指名核对照旧对得上。
#
# 同起点重发，照 ADR-0233 决定三让 v1 退役给 v2，v1 原文不改；退役时刻取登记时刻，重跑整份种子时以重放回答。排在 100 之后：
# 要退的版本由那一节的发布批登进来。合成取值，证据记 S。
"$BIN/parcel-commercial" publish -input "$SEEDS/commercial/publish-rule-package-reissue.json"
"$BIN/parcel-commercial" register-version-closures \
  -input "$SEEDS/commercial/close-rule-package-reissue.json"
