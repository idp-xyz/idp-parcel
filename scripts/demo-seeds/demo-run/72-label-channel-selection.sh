#!/usr/bin/env bash
# 面单渠道择优两件（产品 SYN-PROD-CN-SG-LABEL，映射 SYN-MAP-CN-SG-LABEL-01 的候选是平邮与优先两个渠道产品）：
#   第一件：取数登记上只有平邮登了成本卡，优先参选时没有报价表、记成待判断——择优自动选出平邮并建立面单交易。
#   第二件：把优先也登上、与平邮用同一张成本卡——两家同价，择优答并列、不建立，这件包裹进等人裁的清单；持并列裁决
#           授予的人点名优先并给依据，择优重比一遍，并列仍在，按点名的那一条建立面单交易，裁决挂在那条并列决定上，
#           这件包裹的并列决定都标成已建立、从等人裁的清单上下来。
# 成本由成本卡 SYN-PLAN-CN-SG-COST-01 按委托上申报的重量与两端邮编评出：分区取自卡绑的分区目录（200 → 018 是 Z1），不由
# 调用方给。两件都只走到面单交易建立；发往渠道要先登渠道端点，手工标成已提交与录结果在管理台面单页上做。
#
# 开头与结尾各把取数登回「只有平邮」那一份，重跑从同一个起点开始；中途停下时退出前也尽力登回去——留在「两家都登」，
# 管理台上这个范围的择优建立就一直答并列。每跑一次取数登记添三条修订、两件新包裹（都停在已接受，各占一件的冻结余额）。
# 库要已经灌过步骤 121、493、520。证据只记 S。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env
export IDP_PARCEL_API_BASE
export IDP_PARCEL_DEMO_SERVICE_PRODUCT=SYN-PROD-CN-SG-LABEL
source "$DEMO_DIR/chain.sh"

SCOPE=SYN-SCOPE-01
MAPPING=SYN-MAP-CN-SG-LABEL-01
GROUND=SYN-CHANNEL-LABEL-GROUND-01
PRIORITY=SYN-CHANNEL-LABEL-PRIORITY-01
STAMP="$(date -u +%H%M%S)"
CH_SUBMIT_STOP_AFTER_ACCEPTANCE=1

# 一个候选的取数：走哪条账号使用授权、按哪版供应商协议、用哪版成本卡。两个候选引同一份协议与同一张卡。
_candidate() { # $1 = 渠道产品，$2 = 账号使用授权
  pj candidate="$1" authorization="$2" agreement=SYN-SUPPLIER-TRUNK-CN-SG-01 agreementVersion=v3 buyPlan=SYN-PLAN-CN-SG-COST-01 buyPlanVersion=v1
}
_register_sourcing() { # $1 = 标签，$2 = 候选数组（JSON）
  step "$1" "$OP" POST /channel-selection-sourcing-registrations \
    "$(pj scope="$SCOPE" constraint=UNCONSTRAINED pricingScope="$SCOPE" grantee=SYN-PARTY-OPERATOR-01 candidates:="$2")" \
    201:REGISTERED sourcing.revision sourcing.constraint
}
_selection_body() { # $1 = 交易标识，其余是追加的 k=v
  local transaction=$1
  shift
  pj transaction="$transaction" parcels:='["'"$PARCEL"'"]' scope="$SCOPE" mapping="$MAPPING" "$@"
}
_expect() { # $1 = 说明，$2 = 实得，$3 = 应得
  [[ "$2" == "$3" ]] || { printf '[失败] %s = %s，要 %s。原始响应：\n' "$1" "$2" "$3" >&2; cat "$LAST" >&2; printf '\n' >&2; exit 1; }
}
# 最新一条择优决定里某个候选的结果词。
_candidate_outcome() { # $1 = 渠道产品
  python3 - "$LAST" "$1" <<'PY'
import json, sys
decisions = json.load(open(sys.argv[1], encoding="utf-8")).get("decisions", [])
latest = max(decisions, key=lambda row: row.get("decidedAt", "")) if decisions else {}
for candidate in latest.get("candidates", []):
    if candidate.get("candidate") == sys.argv[2]:
        print(candidate.get("outcome", ""))
PY
}

# 等人裁的清单上这件包裹有几条并列决定。同一件比过几回也只该有最新的那一条。
_awaiting_for_parcel() { # $1 = 包裹
  curl -sS -H "Authorization: Bearer $OP" "$API_BASE/channel-selection-decisions?view=awaiting&scope=${SCOPE}&mapping=${MAPPING}" > "$LAST"
  python3 - "$LAST" "$1" <<'PY'
import json, sys
decisions = json.load(open(sys.argv[1], encoding="utf-8")).get("decisions", [])
print(sum(1 for decision in decisions if decision.get("parcel") == sys.argv[2]))
PY
}
# 全部并列里这件包裹各条决定的去向与所指的交易，去重后逗号连起来。
_standings_for_parcel() { # $1 = 包裹
  python3 - "$LAST" "$1" <<'PY'
import json, sys
decisions = json.load(open(sys.argv[1], encoding="utf-8")).get("decisions", [])
mine = [d for d in decisions if d.get("parcel") == sys.argv[2]]
print(",".join(sorted({d.get("tieStanding", "") + "/" + d.get("establishedTransaction", "") for d in mine})))
PY
}

OP="$(operator_token)"
ONLY_GROUND="[$(_candidate "$GROUND" SYN-CAUTH-LABEL-GROUND-01)]"
BOTH="[$(_candidate "$GROUND" SYN-CAUTH-LABEL-GROUND-01),$(_candidate "$PRIORITY" SYN-CAUTH-LABEL-PRIORITY-01)]"

section "面单渠道择优·第一件：只有平邮登了取数，自动选出"
_register_sourcing "取数登回只有平邮（起点）" "$ONLY_GROUND"
ch_submit
FIRST_PARCEL="$PARCEL"
step "择优建立" "$OP" POST /label-transactions/selected-establishments "$(_selection_body "SYN-LT-SEL-${STAMP}-1")" \
  201:ESTABLISHED selectedCandidate establishment.outcome establishment.transaction.state establishment.transaction.basis.channelAccount establishment.transaction.basis.rate
_expect "选中的候选" "$(jget "$LAST" selectedCandidate)" "$GROUND"
_expect "交易上的费率" "$(jget "$LAST" establishment.transaction.basis.rate)" "SYN-PLAN-CN-SG-COST-01/v1"
# 择优决定的读面只列并列的那些（等人定夺的），选出了唯一一条的这一次不在列表里；它选的是谁看上面那一行答复。

section "面单渠道择优·第二件：两家同价并列，人工裁决"
# 从这里到收尾之间任一步停下，退出前把取数登回只有平邮。lib.sh 的退出清理（删 $LAST）并在同一只 trap 里。
RESTORE_SOURCING=1
_restore_sourcing() {
  if [[ -n "${RESTORE_SOURCING:-}" ]]; then
    curl -sS -o /dev/null -X POST -H 'Content-Type: application/json' -H "Authorization: Bearer ${OP}" \
      --data "$(pj scope="$SCOPE" constraint=UNCONSTRAINED pricingScope="$SCOPE" grantee=SYN-PARTY-OPERATOR-01 candidates:="$ONLY_GROUND")" \
      "${API_BASE}/channel-selection-sourcing-registrations" || printf '[注意] 取数没登回只有平邮，下一次跑开头会先登回\n' >&2
  fi
  rm -f "$LAST"
}
trap _restore_sourcing EXIT
_register_sourcing "取数添上优先（与平邮同一张成本卡）" "$BOTH"
sleep 1
ch_submit
step "择优建立（并列）" "$OP" POST /label-transactions/selected-establishments "$(_selection_body "SYN-LT-SEL-${STAMP}-2")" 200:SELECTION_TIED
_expect "等人裁的清单上这件包裹的并列" "$(_awaiting_for_parcel "$PARCEL")" 1
step "裁决点名一个不在候选里的渠道" "$OP" POST /label-transactions/tie-rulings \
  "$(_selection_body "SYN-LT-SEL-${STAMP}-2" candidate=SYN-CHANNEL-LABEL-UNKNOWN-01 basis="SYN-RULING-BASIS-${STAMP}")" 200:RULED_CANDIDATE_NOT_TIED
# 那一次裁决也重比了一遍、多出一条并列决定：先前那条被它取代，清单上这件包裹仍只有一条。
_expect "又比过一次之后清单上这件包裹的并列" "$(_awaiting_for_parcel "$PARCEL")" 1
step "裁决点名优先" "$OP" POST /label-transactions/tie-rulings \
  "$(_selection_body "SYN-LT-SEL-${STAMP}-2" candidate="$PRIORITY" basis="SYN-RULING-BASIS-${STAMP}")" \
  201:ESTABLISHED selectedCandidate establishment.outcome establishment.transaction.state establishment.transaction.basis.channelAccount
_expect "裁定的候选" "$(jget "$LAST" selectedCandidate)" "$PRIORITY"
_expect "交易上的渠道账号" "$(jget "$LAST" establishment.transaction.basis.channelAccount)" "SYN-CHANNEL-ACCOUNT-LABEL-PRIORITY-01"
step "同一笔交易再裁一次（重放）" "$OP" POST /label-transactions/tie-rulings \
  "$(_selection_body "SYN-LT-SEL-${STAMP}-2" candidate="$PRIORITY" basis="SYN-RULING-BASIS-${STAMP}")" 200:ESTABLISHED establishment.outcome
_expect "重放的建立结果" "$(jget "$LAST" establishment.outcome)" ALREADY_APPLIED
step "并列的择优决定（这个映射）" "$OP" GET "/channel-selection-decisions?view=tied&scope=${SCOPE}&mapping=${MAPPING}" - 200:* outcome page.total
_expect "最新一条并列决定里平邮的结果" "$(_candidate_outcome "$GROUND")" TIED
_expect "最新一条并列决定里优先的结果" "$(_candidate_outcome "$PRIORITY")" TIED
_expect "这件包裹各条并列决定的去向" "$(_standings_for_parcel "$PARCEL")" "ESTABLISHED/SYN-LT-SEL-${STAMP}-2"
_expect "交易建成之后清单上这件包裹的并列" "$(_awaiting_for_parcel "$PARCEL")" 0

section "面单渠道择优·收尾"
_register_sourcing "取数登回只有平邮" "$ONLY_GROUND"
RESTORE_SOURCING=
step "取数登记查看" "$OP" GET /channel-selection-sourcings - 200:CHANNEL_SELECTION_SOURCINGS_LISTED rows.0.scope rows.0.revision

state_set LABEL_SELECTION_FIRST_PARCEL "$FIRST_PARCEL"
state_set LABEL_SELECTION_TIED_PARCEL "$PARCEL"
printf '\n面单渠道择优完成：包裹 %s 自动选出 %s；包裹 %s 并列后裁给 %s。两笔面单交易都停在已建立。证据只记 S。\n' \
  "$FIRST_PARCEL" "$GROUND" "$PARCEL" "$PRIORITY"
