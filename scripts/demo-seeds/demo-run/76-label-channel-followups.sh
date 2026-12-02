#!/usr/bin/env bash
# 面单买到之后的几口：重试不重复买、手工标成结果不确定再收口、照回执录入清单结果（带清单文件）、在渠道上作废与后续动作。
# 对端是 up.sh 起的合成 USPS 对端（scripts/demo-seeds/usps-peer），它不是 USPS，买到的不是邮资。
#
#   重试：    原交易买到面单之后建一笔指回它的重试交易，发往渠道——原面单还算数，不发，点名是哪一张；在渠道上作废原面单
#             之后再建一笔重试，发得出去，换回一张新号。
#   不确定：  第一笔重试改走手工一路（手工不拦）——标成已提交、标成结果不确定、查渠道结果（USPS 没有查询口，如实说）、
#             照回执录成失败；面单交易读面在这一笔上写着结果是谁、凭哪份原件录的。
#   清单：    原面单汇成一张清单，照渠道门户的回执录入受理结果，清单文件一并交进来。
#   作废：    在渠道上作废原面单，再追加一条渠道退款。
#
# 渠道端点在这里再登一条修订，多带一格交寄地时区（面单上的交寄日期按它取当地的今天）。寄收件两端都在美国、借用面单渠道
# 产品与分区目录的缘由同 74-label-channel-connector.sh。
#
# 每跑一次：一件新包裹（停在已接受，占一件的冻结余额）、三笔面单交易、一张清单、一条渠道端点修订。
# 库要已经灌过步骤 121、493、520。证据只记 S。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env
export IDP_PARCEL_API_BASE
export IDP_PARCEL_DEMO_SERVICE_PRODUCT=SYN-PROD-CN-SG-LABEL
export IDP_PARCEL_DEMO_SUBMISSION_OVERRIDES='{
  "senderName": "SYN Sender", "senderPhone": "2025550100", "senderAddress": "1 Synthetic Hub Rd",
  "senderCity": "Washington", "senderRegion": "DC", "senderPostalCode": "20001", "senderCountryCode": "US",
  "recipientName": "SYN Recipient", "recipientPhone": "7815550100", "recipientAddress": "2 Synthetic Ave",
  "recipientCity": "Woburn", "recipientRegion": "MA", "recipientPostalCode": "01801", "recipientCountryCode": "US"
}'
source "$DEMO_DIR/chain.sh"

SCOPE=SYN-SCOPE-01
MAPPING=SYN-MAP-CN-SG-LABEL-01
GROUND=SYN-CHANNEL-LABEL-GROUND-01
ACCOUNT=SYN-CHANNEL-ACCOUNT-LABEL-GROUND-01
STAMP="$(date -u +%H%M%S)"
CH_SUBMIT_STOP_AFTER_ACCEPTANCE=1

_expect() { # $1 = 说明，$2 = 实得，$3 = 应得
  [[ "$2" == "$3" ]] || { printf '[失败] %s = %s，要 %s。原始响应：\n' "$1" "$2" "$3" >&2; cat "$LAST" >&2; printf '\n' >&2; exit 1; }
}
_filled() { # $1 = 说明，$2 = 实得
  [[ -n "$2" ]] || { printf '[失败] %s 是空的。原始响应：\n' "$1" >&2; cat "$LAST" >&2; printf '\n' >&2; exit 1; }
}
_contains() { # $1 = 说明，$2 = 实得，$3 = 应含
  [[ "$2" == *"$3"* ]] || { printf '[失败] %s = %s，里面要有 %s。原始响应：\n' "$1" "$2" "$3" >&2; cat "$LAST" >&2; printf '\n' >&2; exit 1; }
}
_selected() { # $1 = 交易标识，其余是多带的格
  local transaction=$1
  shift
  pj transaction="$transaction" parcels:='["'"$PARCEL"'"]' scope="$SCOPE" mapping="$MAPPING" "$@"
}

[[ -n "${IDP_PARCEL_DEMO_USPS_PEER:-}" ]] || { printf '没有合成 USPS 对端的地址：这套环境是旧的 up.sh 起的，先 down.sh 再 up.sh\n' >&2; exit 1; }
curl -s -o /dev/null "$IDP_PARCEL_DEMO_USPS_PEER/" || { printf '合成 USPS 对端 %s 连不上，日志 %s/usps-peer.log\n' "$IDP_PARCEL_DEMO_USPS_PEER" "$RUN_DIR" >&2; exit 1; }
OP="$(operator_token)"

section "面单后续·原交易买到面单"
step "登记渠道端点（带交寄地时区）" "$OP" POST /label-channel-endpoint-registrations \
  "$(pj channelAccount="$ACCOUNT" kind=USPS endpoint="$IDP_PARCEL_DEMO_USPS_PEER" credentialVar=IDP_PARCEL_LABEL_SYN_TENANT_01__USPS timeoutMs:=5000 \
      settings:='{"mailClass":"USPS_GROUND_ADVANTAGE","rateIndicator":"SP","processingCategory":"MACHINABLE","CRID":"SYN-CRID-01","MID":"SYN-MID-01","accountType":"EPS","accountNumber":"SYN-EPS-01","mailingTimeZone":"America/New_York"}')" \
  201:REGISTERED endpoint.channelAccount endpoint.revision
step "取数登回只有平邮" "$OP" POST /channel-selection-sourcing-registrations \
  "$(pj scope="$SCOPE" constraint=UNCONSTRAINED pricingScope="$SCOPE" grantee=SYN-PARTY-OPERATOR-01 \
      candidates:="[$(pj candidate="$GROUND" authorization=SYN-CAUTH-LABEL-GROUND-01 agreement=SYN-SUPPLIER-TRUNK-CN-SG-01 agreementVersion=v3 buyPlan=SYN-PLAN-CN-SG-COST-01 buyPlanVersion=v1)]")" \
  201:REGISTERED sourcing.revision
ch_submit
FIRST="SYN-LT-FU-${STAMP}-1"
step "择优建立" "$OP" POST /label-transactions/selected-establishments "$(_selected "$FIRST")" 201:ESTABLISHED establishment.transaction.basis.channelAccount
step "发往渠道（连接器买面单）" "$OP" POST /label-transactions/channel-dispatches "$(pj transaction="$FIRST")" \
  201:RESULT_RECORDED transaction.state transaction.parcelResults.0.identifier
FIRST_NUMBER="$(jget "$LAST" transaction.parcelResults.0.identifier)"
_filled "原面单号" "$FIRST_NUMBER"

section "面单后续·重试不重复买"
RETRY="SYN-LT-FU-${STAMP}-2"
step "建立重试交易（指回原交易）" "$OP" POST /label-transactions/selected-establishments \
  "$(_selected "$RETRY" priorTransaction="$FIRST" priorLink=RETRY)" 201:ESTABLISHED establishment.transaction.priorLink.kind
step "重试发往渠道（原面单还算数，不发）" "$OP" POST /label-transactions/channel-dispatches "$(pj transaction="$RETRY")" \
  200:PARCEL_ALREADY_LABELLED missing.0 transaction.state
_contains "点名的那一张" "$(jget "$LAST" missing.0)" "$FIRST_NUMBER"
_expect "重试交易没动" "$(jget "$LAST" transaction.state)" ESTABLISHED

section "面单后续·手工标成结果不确定再收口"
step "标成已提交渠道（手工一路不拦）" "$OP" POST /label-transactions/channel-submissions "$(pj transaction="$RETRY")" 201:APPLIED transaction.state
step "标成结果不确定" "$OP" POST /label-transactions/result-uncertainties "$(pj transaction="$RETRY")" 201:APPLIED transaction.state
_expect "重试交易的状态" "$(jget "$LAST" transaction.state)" RESULT_UNCERTAIN
step "查渠道结果（USPS 没有查询口）" "$OP" POST /label-transactions/channel-settlements "$(pj transaction="$RETRY")" 200:QUERY_NOT_OFFERED_BY_CHANNEL
sleep 1
step "照回执录入结果（门户上没有这一单）" "$OP" POST /label-transactions/channel-results \
  "$(pj transaction="$RETRY" outcome=FAILED observedAt="$(now_utc)" original="SYN-PORTAL-CHECK-${STAMP}" \
      parcels:='[{"parcel":"'"$PARCEL"'","accepted":false,"reason":"SYN-PORTAL-NO-ORDER"}]')" \
  201:APPLIED transaction.state
_expect "重试交易的结果" "$(jget "$LAST" transaction.state)" FAILED

section "面单后续·照回执录入清单结果（带清单文件）"
MANIFEST="SYN-MF-FU-${STAMP}"
step "建立清单" "$OP" POST /label-manifests/establishments \
  "$(pj manifest="$MANIFEST" channelAccount="$ACCOUNT" labels:='[{"transaction":"'"$FIRST"'","parcel":"'"$PARCEL"'"}]' \
      handoverDate="$(TZ=America/New_York date +%Y-%m-%d)" entryPostalCode=20001 \
      origin:='{"street":"1 Synthetic Hub Rd","city":"Washington","region":"DC","postalCode":"20001"}')" \
  201:APPLIED manifest.state manifest.entries.0.identifier
sleep 1
SCAN_FORM="$(printf '%%PDF-1.4 SYNTHETIC scan form %s' "$STAMP" | base64 | tr -d '\n')"
step "录入清单结果（受理，带清单文件）" "$OP" POST /label-manifests/channel-results \
  "$(pj manifest="$MANIFEST" accepted:=true channelReference="SYN-SCAN-${STAMP}" observedAt="$(now_utc)" original="SYN-PORTAL-MF-${STAMP}" \
      document:='{"format":"PDF","body":"'"$SCAN_FORM"'"}')" \
  201:APPLIED manifest.state manifest.channelReference manifest.documentFormat manifest.enteredBy
_expect "清单状态" "$(jget "$LAST" manifest.state)" ACCEPTED
_filled "清单文件摘要" "$(jget "$LAST" manifest.documentDigest)"

section "面单后续·在渠道上作废与后续动作"
step "在渠道上作废原面单" "$OP" POST /label-transactions/channel-voids \
  "$(pj transaction="$FIRST" parcel="$PARCEL" reason="SYN-VOID-${STAMP}")" 201:VOID_RECORDED disposition
step "再作废一次（已记过，不调渠道）" "$OP" POST /label-transactions/channel-voids \
  "$(pj transaction="$FIRST" parcel="$PARCEL" reason="SYN-VOID-${STAMP}")" 200:VOID_ALREADY_RECORDED
sleep 1
step "追加后续动作（渠道退款）" "$OP" POST /label-transactions/follow-up-actions \
  "$(pj transaction="$FIRST" kind=CHANNEL_REFUND parcels:='["'"$PARCEL"'"]' reason="SYN-REFUND-${STAMP}" occurredAt="$(now_utc)")" \
  201:APPLIED transaction.followUpActions.1.kind

section "面单后续·原面单作废之后重试发得出去"
AGAIN="SYN-LT-FU-${STAMP}-3"
step "再建一笔重试交易" "$OP" POST /label-transactions/selected-establishments \
  "$(_selected "$AGAIN" priorTransaction="$FIRST" priorLink=RETRY)" 201:ESTABLISHED establishment.transaction.priorLink.kind
step "重试发往渠道（原面单已作废）" "$OP" POST /label-transactions/channel-dispatches "$(pj transaction="$AGAIN")" \
  201:RESULT_RECORDED transaction.state transaction.parcelResults.0.identifier
AGAIN_NUMBER="$(jget "$LAST" transaction.parcelResults.0.identifier)"
_filled "新面单号" "$AGAIN_NUMBER"
[[ "$AGAIN_NUMBER" != "$FIRST_NUMBER" ]] || { printf '[失败] 重试买到的还是已作废的那个号 %s\n' "$FIRST_NUMBER" >&2; exit 1; }

section "面单后续·读面"
# 管理台面单页「面单交易」签读的就是这一口：人录的那一步在交易一格里写着是谁、凭哪份原件。
step "面单交易查阅（按包裹号）" "$OP" GET "/label-transactions?q=${PARCEL}" - 200:LABEL_TRANSACTIONS_LISTED
python3 - "$LAST" "$FIRST" "$RETRY" "SYN-PORTAL-CHECK-${STAMP}" <<'PY' || { printf '[失败] 读面上的留痕或后续动作不对。原始响应：\n' >&2; cat "$LAST" >&2; printf '\n' >&2; exit 1; }
import json, sys
rows = {row["transactionId"]: row for row in json.load(open(sys.argv[1], encoding="utf-8"))["rows"]}
first, retry = rows[sys.argv[2]], rows[sys.argv[3]]
if first["manualEntries"] != [] or first["followUpKinds"] != ["CHANNEL_VOID", "CHANNEL_REFUND"]:
    sys.exit(1)
entries = retry["manualEntries"]
if [entry["step"] for entry in entries] != ["CHANNEL_RESULT"] or entries[0]["original"] != sys.argv[4] or not entries[0]["enteredBy"]:
    sys.exit(1)
print(f"{'读面上的留痕':<28s} → {retry['transactionId']} step={entries[0]['step']} original={entries[0]['original']} enteredBy={entries[0]['enteredBy']}")
PY

printf '\n面单后续完成：包裹 %s 的原面单 %s（交易 %s）拦住了重试 %s，清单 %s 照回执受理并存下清单文件，原面单作废、退款之后重试 %s 买到新号 %s。对端是合成的，证据只记 S。\n' \
  "$PARCEL" "$FIRST_NUMBER" "$FIRST" "$RETRY" "$MANIFEST" "$AGAIN" "$AGAIN_NUMBER"
