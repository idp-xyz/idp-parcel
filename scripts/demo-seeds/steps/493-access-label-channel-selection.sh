echo "== 面单渠道这条线上另四种运营决定的授予、准入对照与权威区间（access-identity、pilot-governance） =="
# 登记渠道端点、登记渠道择优取数、裁决渠道并列、登记承运商调整成本。照 491 那一节的约定：配置员持有、演示租户登准入对照、
# 本产品登权威区间——少一行，授予齐备也答 OUTSIDE_ADMISSION_SCOPE。四种各自与经办面单交易、接收与审核账单分开授予；
# 演示租户把它们都给了配置员，是这一户的取值。种子不登任何端点、不裁任何并列、不登任何调整成本。证据只记 S。
for interval in label-channel-endpoint-registration channel-selection-sourcing-registration label-channel-tie-ruling supplier-cost-adjustment-registration; do
  "$BIN/parcel-governance-register" authority-interval -input "$SEEDS/governance/82-authority-interval-operation-decision-$interval.json"
done
"$BIN/parcel-access-register" operator-grant -input "$SEEDS/access/54-grants-label-channel-selection.json"
"$BIN/parcel-access-register" admission-scope-mapping-register -input "$SEEDS/access/55-admission-scope-mapping-label-channel-selection.json"
