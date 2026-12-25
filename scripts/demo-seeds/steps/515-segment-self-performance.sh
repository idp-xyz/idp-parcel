echo "== 声明与解除本公司自营的授予、准入对照与权威区间（access-identity、pilot-governance） =="
# 演示租户的配置员持有 FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION 与 FULFILLMENT_SEGMENT_SELF_PERFORMANCE_WITHDRAWAL：
# 本公司自己的人与车跑的段，运营在运输页定成本公司自己运，结算不再答它成本不全。授予、准入对照与权威区间三件齐，少一行也答
# OUTSIDE_ADMISSION_SCOPE。谁持有是租户取值，这里登的是演示租户的取值。种子不声明任何一段自营。证据只记 S。
"$BIN/parcel-governance-register" authority-interval -input "$SEEDS/governance/85-authority-interval-operation-decision-segment-self-performance-declaration.json"
"$BIN/parcel-governance-register" authority-interval -input "$SEEDS/governance/86-authority-interval-operation-decision-segment-self-performance-withdrawal.json"
"$BIN/parcel-access-register" operator-grant -input "$SEEDS/access/60-grants-segment-self-performance.json"
"$BIN/parcel-access-register" admission-scope-mapping-register -input "$SEEDS/access/61-admission-scope-mapping-segment-self-performance.json"
