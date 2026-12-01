echo "== 面单交易经办的授予、准入对照与权威区间（access-identity、pilot-governance） =="
# 两种运营决定：面单交易经办（手工建立、择优建立、提交渠道、结果不确定、后续动作）与渠道结果录入（照渠道门户、回执或邮件录入）。
# 照 487 那一节的约定：配置员持有、演示租户登准入对照、本产品登权威区间——少一行，授予齐备也答 OUTSIDE_ADMISSION_SCOPE。
# 排在 450 之后，因为授予要指名那里登的操作者。谁持有它们是租户取值，这里登的是演示租户的取值。种子不建立任何面单交易。证据只记 S。
for interval in 81-authority-interval-operation-decision-label-transaction-operation 81-authority-interval-operation-decision-label-channel-result-entry; do
  "$BIN/parcel-governance-register" authority-interval -input "$SEEDS/governance/$interval.json"
done
"$BIN/parcel-access-register" operator-grant -input "$SEEDS/access/51-grants-label-transaction-operations.json"
"$BIN/parcel-access-register" admission-scope-mapping-register -input "$SEEDS/access/52-admission-scope-mapping-label-transaction-operations.json"
