#!/usr/bin/env bash
# 面单连接器一件：渠道账号登了渠道端点之后，买面单、出交接清单、拉轨迹都由系统对着渠道去做。对端是 up.sh 起的合成 USPS
# 对端（scripts/demo-seeds/usps-peer），照 USPS 公开接口的形状答；它不是 USPS，买到的不是邮资。
#
#   渠道端点：平邮那个渠道账号（SYN-CHANNEL-ACCOUNT-LABEL-GROUND-01）登一条指向合成对端的端点，凭据只登变量名
#             IDP_PARCEL_LABEL_SYN_TENANT_01__USPS，值是 up.sh 放在 parcel-api 环境里的那一对合成凭据。
#   买面单：  一件美国境内件择优建立面单交易（取数登记上只有平邮，自动选出），发往渠道——连接器换令牌、取付款授权、买面单，
#             跟踪号成这一件的面单号，面单文件存下来；跟踪号同时登成这件包裹的外部承运凭证。
#   交接清单：把这张面单汇成一张清单发往渠道，换回清单号与清单文件。
#   轨迹：    登一条轨迹源端点（分配方填面单交易上的渠道服务方），parcel-dispatch 的拉取节拍凭那份外部承运凭证去问合成对端，
#             拉回「面单已建」「已收到清单」两条，成外部轨迹事实，等时间确认。
#
# USPS 的面单口只买美国境内面单，所以这一件的寄收件两端都在美国，并带着面单要的姓名、电话、城市与州
# （IDP_PARCEL_DEMO_SUBMISSION_OVERRIDES）。演示租户没有美国境内的产品与价卡：这一件借用面单渠道产品 SYN-PROD-CN-SG-LABEL
# 与它的分区目录，两端邮编取 20001 与 01801——目录按邮编前三位读区，200 → 018 那一行读得出 Z1。产品名与邮编因此对不上，
# 它只为把连接器这一路走通；真租户做美国境内件要登自己的产品、价卡与分区目录。
#
# 每跑一次：一件新包裹（停在已接受，占一件的冻结余额）、一笔面单交易、一张清单；渠道端点与轨迹源端点各添一条修订。
# 合成对端只在内存里记发过的号，down.sh 之后再 up，先前买的面单它不认（作废、上清单、查轨迹都答 4xx）。重跑时轨迹源端点
# 已在册，新面单可能在上清单之前先被问过一次，那就要等满一个拉取间隔（60 秒）才拉回第二条。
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
TRACKING_SOURCE=SYN-TRACKING-SOURCE-USPS-01
STAMP="$(date -u +%H%M%S)"
CH_SUBMIT_STOP_AFTER_ACCEPTANCE=1

_expect() { # $1 = 说明，$2 = 实得，$3 = 应得
  [[ "$2" == "$3" ]] || { printf '[失败] %s = %s，要 %s。原始响应：\n' "$1" "$2" "$3" >&2; cat "$LAST" >&2; printf '\n' >&2; exit 1; }
}
_filled() { # $1 = 说明，$2 = 实得
  [[ -n "$2" ]] || { printf '[失败] %s 是空的。原始响应：\n' "$1" >&2; cat "$LAST" >&2; printf '\n' >&2; exit 1; }
}

need_state_env() {
  [[ -n "${IDP_PARCEL_DEMO_USPS_PEER:-}" ]] || { printf '没有合成 USPS 对端的地址：这套环境是旧的 up.sh 起的，先 down.sh 再 up.sh\n' >&2; exit 1; }
  curl -s -o /dev/null "$IDP_PARCEL_DEMO_USPS_PEER/" || { printf '合成 USPS 对端 %s 连不上，日志 %s/usps-peer.log\n' "$IDP_PARCEL_DEMO_USPS_PEER" "$RUN_DIR" >&2; exit 1; }
}
need_state_env
OP="$(operator_token)"

section "面单连接器·渠道端点"
step "登记渠道端点（指向合成 USPS 对端）" "$OP" POST /label-channel-endpoint-registrations \
  "$(pj channelAccount="$ACCOUNT" kind=USPS endpoint="$IDP_PARCEL_DEMO_USPS_PEER" credentialVar=IDP_PARCEL_LABEL_SYN_TENANT_01__USPS timeoutMs:=5000 \
      settings:='{"mailClass":"USPS_GROUND_ADVANTAGE","rateIndicator":"SP","processingCategory":"MACHINABLE","CRID":"SYN-CRID-01","MID":"SYN-MID-01","accountType":"EPS","accountNumber":"SYN-EPS-01"}')" \
  201:REGISTERED endpoint.channelAccount endpoint.kind endpoint.revision
# 管理台面单页「渠道端点」签读的就是这一口：每个账号只列最新一条，凭据只有变量名。
step "渠道端点查看" "$OP" GET /label-channel-endpoints - 200:LABEL_CHANNEL_ENDPOINTS_LISTED
_expect "查看口上这个账号的凭据变量名" "$(jsel "$LAST" rows channelAccount "$ACCOUNT" credentialVar)" IDP_PARCEL_LABEL_SYN_TENANT_01__USPS

section "面单连接器·买面单"
step "取数登回只有平邮" "$OP" POST /channel-selection-sourcing-registrations \
  "$(pj scope="$SCOPE" constraint=UNCONSTRAINED pricingScope="$SCOPE" grantee=SYN-PARTY-OPERATOR-01 \
      candidates:="[$(pj candidate="$GROUND" authorization=SYN-CAUTH-LABEL-GROUND-01 agreement=SYN-SUPPLIER-TRUNK-CN-SG-01 agreementVersion=v3 buyPlan=SYN-PLAN-CN-SG-COST-01 buyPlanVersion=v1)]")" \
  201:REGISTERED sourcing.revision
ch_submit
TRANSACTION="SYN-LT-USPS-${STAMP}"
step "择优建立" "$OP" POST /label-transactions/selected-establishments \
  "$(pj transaction="$TRANSACTION" parcels:='["'"$PARCEL"'"]' scope="$SCOPE" mapping="$MAPPING")" \
  201:ESTABLISHED selectedCandidate establishment.transaction.basis.channelAccount establishment.transaction.basis.channelServicer
_expect "交易上的渠道账号" "$(jget "$LAST" establishment.transaction.basis.channelAccount)" "$ACCOUNT"
SERVICER="$(jget "$LAST" establishment.transaction.basis.channelServicer)"
_filled "交易上的渠道服务方" "$SERVICER"
step "发往渠道（连接器买面单）" "$OP" POST /label-transactions/channel-dispatches "$(pj transaction="$TRANSACTION")" \
  201:RESULT_RECORDED disposition transaction.state transaction.parcelResults.0.identifier transaction.labelDocuments.0.format transaction.labelDocuments.0.bodyStored
_expect "渠道的处置" "$(jget "$LAST" disposition)" ACCEPTED
_expect "交易结果" "$(jget "$LAST" transaction.state)" SUCCEEDED
_expect "面单文件本体存下了" "$(jget "$LAST" transaction.labelDocuments.0.bodyStored)" True
TRACKING_NUMBER="$(jget "$LAST" transaction.parcelResults.0.identifier)"
_filled "跟踪号" "$TRACKING_NUMBER"
step "同一笔再发一次（已经提交过，不重发）" "$OP" POST /label-transactions/channel-dispatches "$(pj transaction="$TRANSACTION")" 200:STEP_REFUSED

section "面单连接器·交接清单"
MANIFEST="SYN-MF-USPS-${STAMP}"
# 交接日期是交接地点的当地日期；这一件从华盛顿交出。
step "建立清单" "$OP" POST /label-manifests/establishments \
  "$(pj manifest="$MANIFEST" channelAccount="$ACCOUNT" labels:='[{"transaction":"'"$TRANSACTION"'","parcel":"'"$PARCEL"'"}]' \
      handoverDate="$(TZ=America/New_York date +%Y-%m-%d)" entryPostalCode=20001 \
      origin:='{"street":"1 Synthetic Hub Rd","city":"Washington","region":"DC","postalCode":"20001"}')" \
  201:APPLIED manifest.state manifest.entries.0.identifier
_expect "清单上的面单号" "$(jget "$LAST" manifest.entries.0.identifier)" "$TRACKING_NUMBER"
step "清单发往渠道（连接器）" "$OP" POST /label-manifests/channel-dispatches "$(pj manifest="$MANIFEST")" \
  201:RESULT_RECORDED disposition manifest.state manifest.channelReference manifest.documentFormat
_expect "清单状态" "$(jget "$LAST" manifest.state)" ACCEPTED
_filled "渠道给的清单号" "$(jget "$LAST" manifest.channelReference)"
_filled "清单文件摘要" "$(jget "$LAST" manifest.documentDigest)"
MANIFEST_NUMBER="$(jget "$LAST" manifest.channelReference)"
# 管理台面单页「交接清单」签读的就是这一口。
step "交接清单查看" "$OP" GET /label-manifests - 200:LABEL_MANIFESTS_LISTED
_expect "查看口上这张清单的清单号" "$(jsel "$LAST" rows manifest "$MANIFEST" channelReference)" "$MANIFEST_NUMBER"

section "面单连接器·拉轨迹"
# 分配方填面单交易上的渠道服务方：面单受理时跟踪号就是按它登成外部承运凭证的，拉取节拍只替这个分配方发出的凭证去问。
step "登记轨迹源端点（指向合成 USPS 对端）" "$OP" POST /transport-fulfillment-tracking-source-endpoint-registrations \
  "$(pj source="$TRACKING_SOURCE" kind=USPS endpoint="$IDP_PARCEL_DEMO_USPS_PEER" credentialVar=IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS timeoutMs:=5000 \
      assigner="$SERVICER" pullIntervalSeconds:=60 pullWindowSeconds:=86400 maxSubjectsPerBeat:=10)" \
  201:ENDPOINT_REGISTERED endpoint.source endpoint.assigner endpoint.revision
# 管理台外部轨迹时间确认页「轨迹源端点」签读的就是这一口。
step "轨迹源端点查看" "$OP" GET /transport-fulfillment-tracking-source-endpoints - 200:TRACKING_SOURCE_ENDPOINTS_LISTED
_expect "查看口上这个源的分配方" "$(jsel "$LAST" endpoints source "$TRACKING_SOURCE" assigner)" "$SERVICER"
_pulled() {
  # 读口一页只交回一部分：按包裹号收窄，这个源下攒多了也读得到这一件的。
  curl -sS -H "Authorization: Bearer $OP" "$API_BASE/transport-fulfillment-external-tracking-facts?source=${TRACKING_SOURCE}&view=current&q=${PARCEL}" > "$LAST" || return 1
  python3 - "$LAST" "$TRACKING_NUMBER" "$PARCEL" <<'PY'
import json, sys
body = json.load(open(sys.argv[1], encoding="utf-8"))
mine = [f for f in body.get("facts", []) if f.get("credential") == sys.argv[2] and f.get("object") == sys.argv[3]]
sys.exit(0 if {f.get("status") for f in mine} >= {"GX", "MA"} else 1)
PY
}
poll "拉回这张面单的两条轨迹" 90 _pulled
python3 - "$LAST" "$TRACKING_NUMBER" <<'PY'
import json, sys
for fact in json.load(open(sys.argv[1], encoding="utf-8"))["facts"]:
    if fact.get("credential") == sys.argv[2]:
        print(f"{'外部轨迹事实':<28s} → status={fact['status']} occurredAt={fact['occurredAt']} object={fact['object']} effectiveBasis={fact['effectiveBasis']}")
PY

state_set LABEL_CONNECTOR_PARCEL "$PARCEL"
state_set LABEL_CONNECTOR_TRANSACTION "$TRANSACTION"
state_set LABEL_CONNECTOR_TRACKING_NUMBER "$TRACKING_NUMBER"
state_set LABEL_CONNECTOR_MANIFEST "$MANIFEST"
printf '\n面单连接器完成：包裹 %s 经连接器买到面单 %s（交易 %s），清单 %s 受理、清单号 %s，轨迹源 %s 拉回两条事实。对端是合成的，证据只记 S。\n' \
  "$PARCEL" "$TRACKING_NUMBER" "$TRANSACTION" "$MANIFEST" "$MANIFEST_NUMBER" "$TRACKING_SOURCE"
