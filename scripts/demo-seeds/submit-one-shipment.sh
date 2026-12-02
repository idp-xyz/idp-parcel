#!/usr/bin/env bash
# 步 0（票 seed-completeness/04）：对已经在跑的 parcel-api 打一次真提交，断言答复是已提交，
# 再从委托查阅把同一笔读回来。
# 答复的 parcels 逐件带回包裹号，配草案里的客户包裹参考（ADR-0223）：本脚本断言草案那一件带回来了，末行打出包裹号——
# 客户追踪视图 GET /v1/customer-tracking-view?parcel=<包裹号> 用的就是它，不用再经操作者渠道去读。
# 答复的 documentNumber 是这一单的运单号（ADR-0355）。提交之后立即按运单号查一次客户追踪（GET /v1/customer-shipment-tracking，ADR-0356），
# 断言委托还没接受时答 AWAITING_ACCEPTANCE——与下面详情断言 SUBMITTED 同一个前提：dispatch 下一拍才判接受。要这台客户端有
# CUSTOMER_SHIPMENT_TRACKING_QUERY 授予（steps/488）。末行带出运单号；接受之后的 PARCELS_LISTED 在 demo-run/chain.sh 的 ch_submit 里查。
#
# 提交走首方客户渠道（票 first-party-api/00，ADR-0139）：先替合成货主系统向演示发行方取一枚客户端凭据令牌
# （operator-channel/customer-token.sh；设了 IDP_PARCEL_CUSTOMER_TOKEN 就直接用它），再带 Bearer 令牌提交。载荷里的
# accessRequestId 是接入请求标识，铸成这一笔的来源请求键。起 API 要带首方族三件部署参数（发行方、JWKS、受众
# idp-parcel-customer-api），见 README「首方客户渠道」一节。
#
# 不进 seed.sh。种子灌的是主数据；这一步是运行时命令，重复跑会多一笔委托（跨秒各落一笔）；同一 UTC 秒内再跑撞同一来源键，提交口答 200 EXISTING_RESULT，脚本因要求 201 失败退出、不落第二笔。
# 列表与详情是操作者查阅读：带配置员的操作者令牌去读（operator-channel/operator-token.sh；设了 IDP_PARCEL_OPERATOR_TOKEN 就
# 直接用它）。读 Intake 未配置或这位操作者没有查阅授予时答 403（PAR-INT-01）。本脚本看到 401 / 403 就停，不换入口、不写库。
# 要让归属答得出本产品承接，隔离写开关设成 SYN-TENANT-01：它只给这个租户的委托受理注入归属坐标（PS 生产归属目录立起
# 之前）——合成货主系统绑的也是这个租户，两值不一致时提交停在 OWNERSHIP_UNRESOLVED。写开关不放行提交口；查阅那两口
# 不看隔离读开关，只认操作者令牌。
# 草案带寄 / 收两端的国家 / 地区码（CN、SG，与种子同款）：演示网络的服务区域按国家覆盖，缺了这两格，
# 服务区域解析在那一侧答资料不足（ADR-0148 决定二）。
# 两端邮编与这一件的尺寸是给受理前估价的（ADR-0179 决定二、四）：售价卡绑分区目录 SYN-CAT-ZONE-CN-SG，收件邮编落在
# 目录条目前缀 018（Z1）上、寄件邮编落在目录的始发覆盖 200 里，分区由这条邮编路线解析；卡按 MAX 计费重，缺尺寸那一件
# 估价答缺件。邮编不加 SYN- 前缀：目录按数字前缀匹配，它们是这笔演示委托的内容，不是任何租户的取值。
set -euo pipefail

base="${IDP_PARCEL_API_BASE:-}"
if [[ -z "$base" ]]; then
  printf 'submit-one-shipment: 需要 IDP_PARCEL_API_BASE，例如 http://127.0.0.1:19080\n' >&2
  exit 1
fi
base="${base%/}"

if ! command -v python3 >/dev/null 2>&1; then
  printf 'submit-one-shipment: 需要 python3 解析 JSON\n' >&2
  exit 1
fi

token="${IDP_PARCEL_CUSTOMER_TOKEN:-}"
if [[ -z "$token" ]]; then
  if ! token="$("$(dirname "$0")/operator-channel/customer-token.sh")"; then
    printf 'submit-one-shipment: 取不到首方客户端令牌——演示发行方起了没有（operator-channel/compose.yaml）\n' >&2
    exit 1
  fi
fi

operator_token="${IDP_PARCEL_OPERATOR_TOKEN:-}"
if [[ -z "$operator_token" ]]; then
  if ! operator_token="$("$(dirname "$0")/operator-channel/operator-token.sh" syn-operator-config-01@syn-tenant-01.example.invalid)"; then
    printf 'submit-one-shipment: 取不到操作者令牌——演示发行方起了没有（operator-channel/compose.yaml）\n' >&2
    exit 1
  fi
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
ref="SYN-CUSTREF-${stamp}"
parcel_ref="SYN-PCLREF-${stamp}"
access_request="SYN-ACCESS-REQUEST-${stamp}"

# 收件邮编缺省 018000（分区目录里的 Z1）。IDP_PARCEL_DEMO_RECIPIENT_POSTAL_CODE 可改，例如 238000 是 Z2：销售价格来源那一段
# 用它发一件走专属卡没谈到的线路的包裹（demo-run/60-sell-price-sources.sh）。
# 服务产品缺省快递 SYN-PROD-CN-SG-EXPRESS。面单渠道那一段改设 IDP_PARCEL_DEMO_SERVICE_PRODUCT，不改这一缺省。
# IDP_PARCEL_DEMO_SUBMISSION_OVERRIDES 是一个 JSON 对象，逐键盖在下面这份载荷上（parcels 整格换）。面单连接器那一段用它
# 发一件带寄收件姓名、电话、城市与州的美国境内件：USPS 的面单口只买境内面单，缺这几格连接器发不出去。
recipient_postal="${IDP_PARCEL_DEMO_RECIPIENT_POSTAL_CODE:-018000}"
overrides="${IDP_PARCEL_DEMO_SUBMISSION_OVERRIDES:-}"
[[ -n "$overrides" ]] || overrides='{}'
service_product="${IDP_PARCEL_DEMO_SERVICE_PRODUCT:-SYN-PROD-CN-SG-EXPRESS}"

body="$(python3 - "$ref" "$parcel_ref" "$access_request" "$recipient_postal" "$service_product" "$overrides" <<'PY'
import json, sys
body = {
    "accessRequestId": sys.argv[3],
    "customerShipmentReference": sys.argv[1],
    "requestedServiceProduct": sys.argv[5],
    "senderRelation": "SYN-SENDER-01",
    "senderAddress": "合成寄件地址",
    "senderPostalCode": "200000",
    "senderCountryCode": "CN",
    "recipientRelation": "SYN-RECIPIENT-01",
    "recipientAddress": "合成收件地址",
    "recipientPostalCode": sys.argv[4],
    "recipientCountryCode": "SG",
    "destinationServiceScope": "SYN-DEST/SG",
    "parcels": [{
        "customerParcelReference": sys.argv[2],
        "declaredWeightValue": "1.50",
        "declaredWeightUnit": "KG",
        "declaredLength": "20",
        "declaredWidth": "15",
        "declaredHeight": "10",
        "declaredDimensionsUnit": "CM",
    }],
}
body.update(json.loads(sys.argv[6]))
print(json.dumps(body, ensure_ascii=False))
PY
)"

post_file="$(mktemp)"
trap 'rm -f "$post_file"' EXIT
post_code="$(curl -sS -o "$post_file" -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' -H "Authorization: Bearer ${token}" \
  --data "$body" "${base}/v1/shipment-requests")"

python3 - "$post_code" "$post_file" "$access_request" "$parcel_ref" <<'PY'
import json, sys
code, path, ref, parcel_ref = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
raw = open(path, encoding="utf-8").read()
if code == "401":
    sys.exit("提交口 401：首方客户端令牌没过校验（发行方、受众或有效期）。本脚本不绕过。应答：\n" + raw)
if code == "403":
    sys.exit("提交口 403：首方族未配置（ACCESS_CHANNEL_NOT_CONFIGURED），或客户端不在客户渠道册、没有提交授予"
             "（CUSTOMER_CLIENT_NOT_GRANTED）。本脚本不绕过。应答：\n" + raw)
if code != "201":
    sys.exit(f"提交口 HTTP {code}，要 201。应答：\n" + raw)
body = json.loads(raw)
if body.get("outcome") != "SUBMITTED":
    sys.exit(f"outcome = {body.get('outcome')!r}，要 SUBMITTED。应答：\n" + raw)
request_id = body.get("shipmentRequestId") or ""
if not request_id:
    sys.exit("201 里没有 shipmentRequestId。应答：\n" + raw)
parcels = body.get("parcels") or []
if len(parcels) != 1 or parcels[0].get("customerParcelReference") != parcel_ref or not parcels[0].get("parcelId"):
    sys.exit(f"201 的 parcels 没有把草案那一件（{parcel_ref}）连同包裹号带回来。应答：\n" + raw)
document_number = body.get("documentNumber") or ""
if not document_number:
    sys.exit("201 里没有 documentNumber（运单号）：演示租户的单据编号时区登了没有（steps/050）。应答：\n" + raw)
open(path, "w", encoding="utf-8").write(request_id + "\n" + ref + "\n" + parcels[0]["parcelId"] + "\n" + document_number + "\n")
PY

request_id="$(sed -n '1p' "$post_file")"
ref="$(sed -n '2p' "$post_file")"  # 来源请求键：首方族由接入请求标识铸成
parcel_id="$(sed -n '3p' "$post_file")"
document_number="$(sed -n '4p' "$post_file")"

tracking_file="$(mktemp)"
trap 'rm -f "$post_file" "$tracking_file"' EXIT
tracking_code="$(curl -sS -o "$tracking_file" -w '%{http_code}' -H "Authorization: Bearer ${token}" \
  --get "${base}/v1/customer-shipment-tracking" --data-urlencode "documentNumber=${document_number}")"
python3 - "$tracking_code" "$tracking_file" "$document_number" <<'PY'
import json, sys
code, path, number = sys.argv[1], sys.argv[2], sys.argv[3]
raw = open(path, encoding="utf-8").read()
if code == "403":
    sys.exit("按运单号查 403：客户端没有 CUSTOMER_SHIPMENT_TRACKING_QUERY 授予（steps/488），或首方族未配置。本脚本不绕过。应答：\n" + raw)
if code != "200":
    sys.exit(f"按运单号查 HTTP {code}，要 200。应答：\n" + raw)
outcome = json.loads(raw).get("outcome")
if outcome != "AWAITING_ACCEPTANCE":
    sys.exit(f"接受之前按运单号 {number} 查答 {outcome!r}，要 AWAITING_ACCEPTANCE（dispatch 已判过接受时会失败，与下面详情断言 SUBMITTED 同一个前提）。应答：\n" + raw)
PY

list_file="$(mktemp)"
trap 'rm -f "$post_file" "$tracking_file" "$list_file"' EXIT
list_code="$(curl -sS -o "$list_file" -w '%{http_code}' -H "Authorization: Bearer ${operator_token}" "${base}/shipment-request-views")"
python3 - "$list_code" "$list_file" "$request_id" <<'PY'
import json, sys
code, path, request_id = sys.argv[1], sys.argv[2], sys.argv[3]
raw = open(path, encoding="utf-8").read()
if code == "403":
    sys.exit("委托列表 403：读 Intake 未配置，或这位操作者没有查阅授予。提交已经落成已提交。本脚本不绕过。应答：\n" + raw)
if code != "200":
    sys.exit(f"委托列表 HTTP {code}，要 200。应答：\n" + raw)
body = json.loads(raw)
if body.get("outcome") != "LISTED":
    sys.exit(f"列表 outcome = {body.get('outcome')!r}，要 LISTED。应答：\n" + raw)
matched = [row for row in body.get("requests") or [] if row.get("shipmentRequestId") == request_id]
if len(matched) != 1 or matched[0].get("state") != "SUBMITTED":
    sys.exit(f"列表里没有状态为已提交的 {request_id}。应答：\n" + raw)
PY

detail_file="$(mktemp)"
trap 'rm -f "$post_file" "$tracking_file" "$list_file" "$detail_file"' EXIT
detail_code="$(curl -sS -o "$detail_file" -w '%{http_code}' -H "Authorization: Bearer ${operator_token}" \
  --get "${base}/shipment-request-views" --data-urlencode "shipmentRequestId=${request_id}")"
python3 - "$detail_code" "$detail_file" "$request_id" "$ref" "$parcel_id" "$parcel_ref" "$document_number" <<'PY'
import json, sys
code, path, request_id, ref, parcel_id, parcel_ref, document_number = sys.argv[1:8]
raw = open(path, encoding="utf-8").read()
if code == "403":
    sys.exit("委托详情 403：读 Intake 未配置，或这位操作者没有查阅授予。本脚本不绕过。应答：\n" + raw)
if code != "200":
    sys.exit(f"委托详情 HTTP {code}，要 200。应答：\n" + raw)
body = json.loads(raw)
request = body.get("request") or {}
if body.get("outcome") != "REQUEST_VIEW" or request.get("shipmentRequestId") != request_id or request.get("state") != "SUBMITTED":
    sys.exit(f"详情不是这一笔已提交委托。应答：\n" + raw)
if request.get("sourceRequestKey") != ref:
    sys.exit(f"详情来源键 = {request.get('sourceRequestKey')!r}，要 {ref!r}。应答：\n" + raw)
declared = [parcel.get("parcelId") for parcel in request.get("declaredParcels") or []]
if declared != [parcel_id]:
    sys.exit(f"详情里的声明包裹 = {declared!r}，要提交答复带回的 [{parcel_id!r}]。应答：\n" + raw)
print(f"已提交 {request_id} 来源键 {ref}；列表与详情都读到 SUBMITTED；包裹号 {parcel_id}（客户包裹参考 {parcel_ref}）；运单号 {document_number}（接受前按号查 AWAITING_ACCEPTANCE）")
PY
