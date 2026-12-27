echo "== 手工登记集包的授予、准入对照与权威区间（access-identity、pilot-governance） =="
# 演示租户的配置员持有 MANUAL_CONSOLIDATION_ENTRY：在「网点作业 → 集包」照装袋单开袋、装货、封袋。授予、准入对照与权威区间三件齐，
# 少一行也答 OUTSIDE_ADMISSION_SCOPE。谁持有是租户取值，这里登的是演示租户的取值。种子不开任何袋子。证据只记 S。
"$BIN/parcel-governance-register" authority-interval -input "$SEEDS/governance/87-authority-interval-operation-decision-manual-consolidation-entry.json"
"$BIN/parcel-access-register" operator-grant -input "$SEEDS/access/62-grants-manual-consolidation-entry.json"
"$BIN/parcel-access-register" admission-scope-mapping-register -input "$SEEDS/access/63-admission-scope-mapping-manual-consolidation-entry.json"
