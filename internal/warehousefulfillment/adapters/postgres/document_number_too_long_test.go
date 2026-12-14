package postgres_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/warehousefulfillment/application"
)

// 仓配三类单据在「单据号太长」上的真库用例（docnumber.NumberTooLong）：租户的规则带了仓与货主的代码，带上真代码之后号超出
// 长度上限。三类都要证同一件事——答的是业务答案，单据不落，受理事务照常提交而取号留下的痕迹一行也没有（适配器在保存点里
// 退掉了）。规则的固定文字特意写长：登记时按占位取值查长度过得去，换成合成仓与合成货主的真代码就超了。

// registerRule 给合成租户登一版编号规则。
func (world preAdviceWorld) registerRule(t *testing.T, code docnumber.TypeCode, template string, effectiveFrom time.Time) {
	t.Helper()
	var registration docnumber.RuleRegistration
	err := world.transactor.WithinTransaction(t.Context(), func(ctx context.Context) error {
		var registerErr error
		registration, registerErr = world.registrar.RegisterRule(ctx, docnumber.RegisterRuleCommand{
			Tenant: "SYN-TENANT-01", Type: code, Template: template, EffectiveFrom: effectiveFrom, RegisteredBy: "SYN-TEST",
		})
		return registerErr
	})
	if err != nil || registration.Outcome != docnumber.VersionRegistered {
		t.Fatalf("登 %s 的编号规则：%+v %v", code, registration, err)
	}
}

// numberingTraces 数合成租户这一类单据在平台序列表与号段用量册上留下的行。分了号段的序列，范围键是租户接上号段键，所以按
// 前缀数。
func (world preAdviceWorld) numberingTraces(t *testing.T, code docnumber.TypeCode) (sequences, usage int) {
	t.Helper()
	if err := world.pool.QueryRow(t.Context(),
		`SELECT (SELECT count(*) FROM platform.numbering_sequence WHERE left(scope, length($1)) = $1 AND doc_type = $2),
		        (SELECT count(*) FROM document_numbering.series_usage WHERE tenant_id = $1 AND type_code = $2)`,
		"SYN-TENANT-01", string(code),
	).Scan(&sequences, &usage); err != nil {
		t.Fatal(err)
	}
	return sequences, usage
}

func (world preAdviceWorld) rowCount(t *testing.T, table string) int {
	t.Helper()
	var count int
	if err := world.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM warehouse_fulfillment.`+table+` WHERE tenant_id = $1`, "SYN-TENANT-01").Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

var ruleInForceSince = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// Covers: 入库预报——号太长答 DOCUMENT_NUMBER_TOO_LONG，不留预报、不留取号痕迹；租户把格式改短之后同一请求重交即受理，
// 拿到的是这条号段的第一个号。
func TestInboundPreAdviceAnswersDocumentNumberTooLongAndKeepsNothing(t *testing.T) {
	world := newPreAdviceWorld(t, preAdviceNumberingInstant)
	world.seedWarehouse(t, nil)
	world.seedGoods(t)
	world.registerRule(t, "INBOUND_PRE_ADVICE", "INBOUND-{site}-{owner}-{yyyy}{mm}{dd}-{seq:5}", ruleInForceSince)

	refused := world.accept(t, preAdviceAcceptCommand(t, "REQ-LONG", nil))
	if _, has := refused.PreAdvice(); refused.Outcome() != application.PreAdviceOutcomeDocumentNumberTooLong || has {
		t.Fatalf("号太长 = %s 带预报 %v", refused.Outcome(), has)
	}
	if sequences, usage := world.numberingTraces(t, "INBOUND_PRE_ADVICE"); sequences != 0 || usage != 0 || world.rowCount(t, "inbound_pre_advice") != 0 {
		t.Fatalf("号太长之后还留着：序列 %d 行、用量册 %d 行、预报 %d 份", sequences, usage, world.rowCount(t, "inbound_pre_advice"))
	}

	world.registerRule(t, "INBOUND_PRE_ADVICE", "IB-{site}-{yyyy}{mm}{dd}-{seq:5}", ruleInForceSince.AddDate(0, 6, 0))
	accepted := world.accept(t, preAdviceAcceptCommand(t, "REQ-LONG", nil))
	advice, _ := accepted.PreAdvice()
	number, numbered := advice.DocumentNumber()
	if accepted.Outcome() != application.PreAdviceOutcomeAdvised || !numbered || number.String() != "IB-SYN-WH-01-20261120-00001" {
		t.Fatalf("格式改短之后重交 = %s %q", accepted.Outcome(), number.String())
	}
}

// Covers: 出库请求——号太长答 DOCUMENT_NUMBER_TOO_LONG，不落请求、不留预占、不留取号痕迹。
func TestOutboundRequestAnswersDocumentNumberTooLongAndKeepsNothing(t *testing.T) {
	world := newReceiptWorld(t)
	world.seedStorageStock(t, 10)
	world.registerRule(t, "OUTBOUND_REQUEST", "OUTBOUND-{site}-{owner}-{yyyy}{mm}{dd}-{seq:5}", ruleInForceSince)

	refused := world.acceptOutbound(t, world.outbound(t), outboundCommand(t, "REQ-OB-LONG", 6))
	if _, has := refused.Request(); refused.Outcome() != application.OutboundDocumentNumberTooLong ||
		refused.Outcome().String() != "DOCUMENT_NUMBER_TOO_LONG" || has {
		t.Fatalf("号太长 = %s 带请求 %v", refused.Outcome(), has)
	}
	if sequences, usage := world.numberingTraces(t, "OUTBOUND_REQUEST"); sequences != 0 || usage != 0 ||
		world.rowCount(t, "outbound_request") != 0 || reservedQuantity(t, world) != 0 {
		t.Fatalf("号太长之后还留着：序列 %d 行、用量册 %d 行、请求 %d 张、占用 %d",
			sequences, usage, world.rowCount(t, "outbound_request"), reservedQuantity(t, world))
	}
}

// Covers: 退货预报——号太长答 DOCUMENT_NUMBER_TOO_LONG，不落预报、不留取号痕迹。
func TestReturnPreAdviceAnswersDocumentNumberTooLongAndKeepsNothing(t *testing.T) {
	world := newReceiptWorld(t)
	world.seedReceiving(t)
	world.registerRule(t, "RETURN_PRE_ADVICE", "RETURNED-{site}-{owner}-{yyyy}{mm}{dd}-{seq:5}", ruleInForceSince)

	refused := world.acceptReturn(t, world.returns(t), "return-long", "TRK-LONG")
	if _, has := refused.Advice(); refused.Outcome() != application.ReturnDocumentNumberTooLong ||
		refused.Outcome().String() != "DOCUMENT_NUMBER_TOO_LONG" || has {
		t.Fatalf("号太长 = %s 带预报 %v", refused.Outcome(), has)
	}
	if sequences, usage := world.numberingTraces(t, "RETURN_PRE_ADVICE"); sequences != 0 || usage != 0 || world.rowCount(t, "return_pre_advice") != 0 {
		t.Fatalf("号太长之后还留着：序列 %d 行、用量册 %d 行、预报 %d 份", sequences, usage, world.rowCount(t, "return_pre_advice"))
	}
}

// Covers: 退货预报——编号规则撞号答 NUMBERING_RULE_COLLISION 这一格业务答案，不落预报；取过的流水退回保存点，租户换了不撞的
// 格式之后同一请求重交即受理，拿到的是第一个号。
func TestReturnPreAdviceAnswersNumberingRuleCollisionAndKeepsNothing(t *testing.T) {
	world := newReceiptWorld(t)
	world.seedReceiving(t)
	handler := world.returns(t)

	var first string
	for index := range docnumber.MaxSkippedNumbers {
		accepted := world.acceptReturn(t, handler, fmt.Sprintf("return-old-%02d", index), fmt.Sprintf("TRK-OLD-%02d", index))
		advice, has := accepted.Advice()
		if accepted.Outcome() != application.ReturnAccepted || !has || len(advice.Number) < 6 {
			t.Fatalf("先受理第 %d 份 = %s %q", index, accepted.Outcome(), advice.Number)
		}
		if index == 0 {
			first = advice.Number
		}
	}
	// 不分周期的新格式从流水 1 起，渲染出的前几个号正是默认格式当天已用的那几个。
	prefix := first[:len(first)-5]
	world.registerRule(t, "RETURN_PRE_ADVICE", prefix+"{seq:5}", ruleInForceSince)

	collided := world.acceptReturn(t, handler, "return-collided", "TRK-COLLIDED")
	if _, has := collided.Advice(); collided.Outcome() != application.ReturnNumberingCollision ||
		collided.Outcome().String() != "NUMBERING_RULE_COLLISION" || has {
		t.Fatalf("撞号 = %s 带预报 %v", collided.Outcome(), has)
	}
	if count := world.rowCount(t, "return_pre_advice"); count != docnumber.MaxSkippedNumbers {
		t.Fatalf("撞号之后预报有 %d 份，撞号那一份不该落", count)
	}

	world.registerRule(t, "RETURN_PRE_ADVICE", "RTN-{seq:5}", ruleInForceSince.Add(time.Hour))
	resumed := world.acceptReturn(t, handler, "return-collided", "TRK-COLLIDED")
	if advice, has := resumed.Advice(); resumed.Outcome() != application.ReturnAccepted || !has || advice.Number != "RTN-00001" {
		t.Fatalf("换格式后重交 = %s %q——撞号那一次取过的流水该退回保存点", resumed.Outcome(), advice.Number)
	}
}
