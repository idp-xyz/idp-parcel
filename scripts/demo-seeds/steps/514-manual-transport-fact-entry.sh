echo "== 手工登记运输事实的授予、准入对照与权威区间（access-identity、pilot-governance） =="
# 演示租户的配置员持有 MANUAL_TRANSPORT_FACT_ENTRY：交接、派送结果与有效交付照单据手工登记。授予、准入对照与权威区间三件齐，
# 少一行也答 OUTSIDE_ADMISSION_SCOPE。谁持有是租户取值，这里登的是演示租户的取值。种子不形成任何运输事实。证据只记 S。
"$BIN/parcel-governance-register" authority-interval -input "$SEEDS/governance/84-authority-interval-operation-decision-manual-transport-fact-entry.json"
"$BIN/parcel-access-register" operator-grant -input "$SEEDS/access/58-grants-manual-transport-fact-entry.json"
"$BIN/parcel-access-register" admission-scope-mapping-register -input "$SEEDS/access/59-admission-scope-mapping-manual-transport-fact-entry.json"
