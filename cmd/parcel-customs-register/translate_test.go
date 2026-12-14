package main

import (
	"strings"
	"testing"
)

// 本文件证译装的拒绝面：形状坏、词表外、必填缺——一律在入库前拒并指名差哪格，
// 用例一步不走。绿路径的字段保真在 main_test 经 execute 对替身册断言。

// TestCommandForRejectsUnknownCommand 证命令集封闭：集合外的命令拒收并列出全部命令。
func TestCommandForRejectsUnknownCommand(t *testing.T) {
	if _, err := commandFor("case-closure", []byte(`{}`)); err == nil {
		t.Fatalf("集合外命令要拒（案件关闭是判断链动作，不是配置登记）")
	}
}

// TestCommandForRejectsUnknownFields 证命令表上每一条都拒未知字段：打错的键静默丢弃
// 会让操作员以为登进去的比实际多。
func TestCommandForRejectsUnknownFields(t *testing.T) {
	for _, command := range allCommands {
		if _, err := commandFor(command, []byte(`{"typo": 1}`)); err == nil {
			t.Fatalf("%s 未拒未知字段", command)
		}
	}
}

// TestCommandForRejectsBlankIdentifiers 证有构造门的标识在译装处就拒：空白租户、
// 空白单元不该走到受理门才发现。
func TestCommandForRejectsBlankIdentifiers(t *testing.T) {
	cases := map[string]string{
		commandReadinessRegister: `{
			"tenantId": "  ", "unitId": "unit-1",
			"basisRef": "basis-1", "judgedAt": "2026-08-24T01:00:00Z"
		}`,
		commandAuthorityGrant: `{
			"tenantId": "SYN-T1", "unitId": "",
			"authorityRef": "authority-1", "grantedAt": "2026-08-24T01:00:00Z"
		}`,
		commandInterpretationRule: `{
			"tenantId": "SYN-T1", "resultLayer": "RELEASE_RESULT",
			"jurisdictionRef": "SYN-JURIS-DE", "ruleRef": " ",
			"appliesFrom": "2026-08-24T01:00:00Z"
		}`,
		commandGateFinding: `{
			"tenantId": "SYN-T1", "scopeRef": "scope-1", "action": "FINAL_DELIVERY",
			"boundaryRef": "boundary-1", "preconditionRef": "", "state": "MET"
		}`,
		commandCandidatePort: `{
			"tenantId": "SYN-T1", "portRef": "  ",
			"appliesFrom": "2026-08-24T01:00:00Z"
		}`,
		commandDeclarationPath: `{
			"tenantId": "SYN-T1", "pathRef": "SYN-PATH-01", "portRef": "SYN-PORT-01",
			"direction": "IMPORT", "declarationMode": " ",
			"appliesFrom": "2026-08-24T01:00:00Z"
		}`,
		commandRegulatoryCredential: `{
			"tenantId": "SYN-T1", "credentialId": " ", "issuerRef": "SYN-AUTHORITY-01",
			"holderRef": "SYN-HOLDER-01", "procedureRef": "SYN-PROC-01",
			"validFrom": "2026-09-01T00:00:00Z", "validTo": "2027-09-01T00:00:00Z"
		}`,
		commandDutyCollaboration: `{
			"tenantId": "SYN-T1", "kind": "ASSESSED_DUTY", "dutyRef": "SYN-DUTY-01/v1",
			"scopeRef": "", "obligorRef": "SYN-OBLIGOR-01",
			"requirementRef": "SYN-ASSESSMENT-01", "targetRef": "SYN-DUTY-DESK"
		}`,
		commandDutyPaymentVerification: `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "  ", "fundsVersion": "SYN-FUNDS-01/v1",
			"scopeRef": "SYN-UNIT-01", "procedureRef": "SYN-PROC-01", "coverage": "PARTIAL", "delta": "SHORT",
			"validity": "PENDING", "basis": "SYN-RULE-01"
		}`,
	}
	for command, raw := range cases {
		if _, err := commandFor(command, []byte(raw)); err == nil {
			t.Fatalf("%s 未拒空白标识", command)
		}
	}
}

// TestCommandForRequiresTheProcedureOnAVerification 证核对输入的监管程序在译装处必填（票 sa-cc/12 裁决 1）：
// 付款人那一维的规则按它读，与三轴同一种形——由登记方说这次核对在哪个程序下判，入口不从范围推；
// 缺席与空白都是用法错误，不是任何一格业务答案。
func TestCommandForRequiresTheProcedureOnAVerification(t *testing.T) {
	for name, raw := range map[string]string{
		"缺席": `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "SYN-FUNDS-01", "fundsVersion": "SYN-FUNDS-01/v1",
			"scopeRef": "SYN-UNIT-01", "coverage": "PARTIAL", "delta": "SHORT",
			"validity": "PENDING", "basis": "SYN-RULE-01"
		}`,
		"空白": `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "SYN-FUNDS-01", "fundsVersion": "SYN-FUNDS-01/v1",
			"scopeRef": "SYN-UNIT-01", "procedureRef": "  ", "coverage": "PARTIAL", "delta": "SHORT",
			"validity": "PENDING", "basis": "SYN-RULE-01"
		}`,
	} {
		if _, err := commandFor(commandDutyPaymentVerification, []byte(raw)); err == nil {
			t.Fatalf("监管程序%s未在译装处被拒", name)
		}
	}
}

// TestCommandForRequiresTheFundsVersionOnAVerification 证核对输入「比的是资金事实的哪一版」在译装处必填（票
// sa-cc/19 做法 3）：同一事实两版并存时「最近接收」答的是到达顺序，不是核对所指，入口不替登记方选；缺席与空白
// 都是用法错误，不是任何一格业务答案。
func TestCommandForRequiresTheFundsVersionOnAVerification(t *testing.T) {
	for name, raw := range map[string]string{
		"缺席": `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "SYN-FUNDS-01",
			"scopeRef": "SYN-UNIT-01", "procedureRef": "SYN-PROC-01", "coverage": "PARTIAL", "delta": "SHORT",
			"validity": "PENDING", "basis": "SYN-RULE-01"
		}`,
		"空白": `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "SYN-FUNDS-01", "fundsVersion": "  ",
			"scopeRef": "SYN-UNIT-01", "procedureRef": "SYN-PROC-01", "coverage": "PARTIAL", "delta": "SHORT",
			"validity": "PENDING", "basis": "SYN-RULE-01"
		}`,
	} {
		if _, err := commandFor(commandDutyPaymentVerification, []byte(raw)); err == nil {
			t.Fatalf("资金事实版本%s未在译装处被拒", name)
		}
	}
}

// TestCommandForRejectsVocabularyOutsideTheClosedSets 证枚举词表封闭：层六值、动作
// 四值、义务态三值、前置态三值，词表外的取值在译装处指名拒绝。
func TestCommandForRejectsVocabularyOutsideTheClosedSets(t *testing.T) {
	cases := []struct {
		command string
		raw     string
		want    string
	}{
		{commandInterpretationRule, `{
			"tenantId": "SYN-T1", "resultLayer": "CLEARANCE_DONE", "ruleRef": "rule-1"
		}`, "resultLayer"},
		{commandGateCatalog, `{
			"tenantId": "SYN-T1", "scopeRef": "scope-1", "action": "RECEIVE",
			"boundaryRef": "boundary-1", "registeredAt": "2026-08-24T01:00:00Z"
		}`, "action"},
		{commandObligationItem, `{
			"tenantId": "SYN-T1", "caseRef": "case-1", "obligation": "duty-1",
			"scope": "scope-1", "state": "DONE", "basis": "basis-1",
			"appliesFrom": "2026-08-24T01:00:00Z"
		}`, "state"},
		{commandGateFinding, `{
			"tenantId": "SYN-T1", "scopeRef": "scope-1", "action": "FINAL_DELIVERY",
			"boundaryRef": "boundary-1", "preconditionRef": "pre-1", "state": "UNKNOWN"
		}`, "state"},
		{commandCaseRequirement, `{
			"tenantId": "SYN-T1", "jurisdictionRef": "JURIS/DE", "direction": "TRANSIT",
			"procedureRef": "PROC/EXPORT-STANDARD", "required": true, "basis": "basis-1"
		}`, "direction"},
		{commandJurisdictionCoverage, `{
			"tenantId": "SYN-T1", "jurisdictionRef": "JURIS/DE", "appliesFrom": "2026-08-24T01:00:00Z",
			"countries": ["DE", "ZZ"], "basis": "basis-1"
		}`, "country"},
		{commandDeclarationPath, `{
			"tenantId": "SYN-T1", "pathRef": "SYN-PATH-01", "portRef": "SYN-PORT-01",
			"direction": "TRANSIT", "declarationMode": "SYN-MODE-GENERAL",
			"appliesFrom": "2026-08-24T01:00:00Z"
		}`, "direction"},
		// 义务依据二值：打错的词是用法错误；缺席（空串）不在此表——那是「税费结果还没到」，
		// 由用例答业务未决，译装放行（见 duty_registers_test 义务依据缺席那例）。
		{commandDutyCollaboration, `{
			"tenantId": "SYN-T1", "kind": "MAYBE", "dutyRef": "SYN-DUTY-01/v1",
			"scopeRef": "SYN-UNIT-01", "obligorRef": "SYN-OBLIGOR-01",
			"requirementRef": "SYN-ASSESSMENT-01", "targetRef": "SYN-DUTY-DESK"
		}`, "kind"},
		{commandDutyPaymentVerification, `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "SYN-FUNDS-01", "fundsVersion": "SYN-FUNDS-01/v1",
			"scopeRef": "SYN-UNIT-01", "procedureRef": "SYN-PROC-01", "coverage": "ALL", "delta": "SHORT",
			"validity": "PENDING", "basis": "SYN-RULE-01"
		}`, "coverage"},
		{commandDutyPaymentVerification, `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "SYN-FUNDS-01", "fundsVersion": "SYN-FUNDS-01/v1",
			"scopeRef": "SYN-UNIT-01", "procedureRef": "SYN-PROC-01", "coverage": "PARTIAL", "delta": "MISSING",
			"validity": "PENDING", "basis": "SYN-RULE-01"
		}`, "delta"},
		{commandDutyPaymentVerification, `{
			"tenantId": "SYN-T1", "dutyRef": "SYN-DUTY-01/v1", "fundsRef": "SYN-FUNDS-01", "fundsVersion": "SYN-FUNDS-01/v1",
			"scopeRef": "SYN-UNIT-01", "procedureRef": "SYN-PROC-01", "coverage": "PARTIAL", "delta": "SHORT",
			"validity": "", "basis": "SYN-RULE-01"
		}`, "validity"},
	}
	for _, spec := range cases {
		_, err := commandFor(spec.command, []byte(spec.raw))
		if err == nil {
			t.Fatalf("%s 未拒词表外取值", spec.command)
		}
		if !strings.Contains(err.Error(), spec.want) {
			t.Fatalf("%s 的拒绝没指名 %s：%v", spec.command, spec.want, err)
		}
	}
}

// TestCommandForRejectsHandedToMismatch 证承接配对在译装处双向守住：承接项必须指名
// 接收责任方，非承接项带承接对象会被适配器静默丢弃——静默丢弃就是要拒的理由。
func TestCommandForRejectsHandedToMismatch(t *testing.T) {
	handedOverWithoutReceiver := `{
		"tenantId": "SYN-T1", "caseRef": "case-1", "obligation": "duty-1",
		"scope": "scope-1", "state": "HANDED_OVER", "basis": "basis-1",
		"appliesFrom": "2026-08-24T01:00:00Z"
	}`
	if _, err := commandFor(commandObligationItem, []byte(handedOverWithoutReceiver)); err == nil {
		t.Fatalf("承接项缺接收责任方要拒（CONTEXT「来源责任方、接收责任方、接受决定及权限」）")
	}
	concludedWithReceiver := `{
		"tenantId": "SYN-T1", "caseRef": "case-1", "obligation": "duty-1",
		"scope": "scope-1", "state": "CONCLUDED", "basis": "basis-1",
		"handedTo": "someone", "appliesFrom": "2026-08-24T01:00:00Z"
	}`
	if _, err := commandFor(commandObligationItem, []byte(concludedWithReceiver)); err == nil {
		t.Fatalf("非承接项带承接对象要拒，不得静默丢弃")
	}
}

// TestCommandForGuardsTheConflictBasisBothWays 证冲突依据在译装处双向守住：冲突项至少
// 两份互不相同的事实引用，非冲突项带冲突依据会被适配器静默丢弃。
func TestCommandForGuardsTheConflictBasisBothWays(t *testing.T) {
	item := func(state, refs string) []byte {
		return []byte(`{
			"tenantId": "SYN-T1", "caseRef": "case-1", "obligation": "duty-1",
			"scope": "scope-1", "state": "` + state + `", "basis": "basis-1",
			"conflictsWith": ` + refs + `, "appliesFrom": "2026-08-24T01:00:00Z"
		}`)
	}
	if _, err := commandFor(commandObligationItem, item("CONFLICT", `["fact/a", "fact/b"]`)); err != nil {
		t.Fatalf("带两份相互矛盾事实的冲突项应收下：%v", err)
	}
	for name, raw := range map[string][]byte{
		"冲突项缺冲突依据":  item("CONFLICT", `[]`),
		"冲突项只有一份事实": item("CONFLICT", `["fact/a"]`),
		"冲突项两份引用相同": item("CONFLICT", `["fact/a", "fact/a"]`),
		"非冲突项带冲突依据": item("UNRESOLVED", `["fact/a", "fact/b"]`),
	} {
		if _, err := commandFor(commandObligationItem, raw); err == nil {
			t.Fatalf("%s要拒", name)
		}
	}
}

// TestCommandForRejectsAbsentRegistrationInstant 证目录登记时刻必填：两本目录的
// registeredAt 在领域与库上都没有零值门（timestamptz 装得下 0001 年），缺格只能在
// 译装处拦，否则「没给」会静默变成一个错的事实。
func TestCommandForRejectsAbsentRegistrationInstant(t *testing.T) {
	cases := map[string]string{
		commandObligationCatalog: `{"tenantId": "SYN-T1", "caseRef": "case-1"}`,
		commandGateCatalog: `{
			"tenantId": "SYN-T1", "scopeRef": "scope-1",
			"action": "OUTBOUND_RELEASE", "boundaryRef": "boundary-1"
		}`,
	}
	for command, raw := range cases {
		_, err := commandFor(command, []byte(raw))
		if err == nil {
			t.Fatalf("%s 未拒缺席的 registeredAt", command)
		}
		if !strings.Contains(err.Error(), "registeredAt") {
			t.Fatalf("%s 的拒绝没指名 registeredAt：%v", command, err)
		}
	}
}

// TestCommandForRejectsAbsentAppliesFrom 证版本键上的生效起点必填：解释规则与口岸/
// 路径两目录同款——起点在键上且领域与库都没有零值门（timestamptz 装得下 0001 年），
// 缺格只能在译装处拦——静默落成 0001 年的版本边界正是「缺格变成错事实」。
func TestCommandForRejectsAbsentAppliesFrom(t *testing.T) {
	cases := map[string]string{
		commandInterpretationRule: `{
			"tenantId": "SYN-T1", "resultLayer": "RELEASE_RESULT",
			"jurisdictionRef": "SYN-JURIS-DE", "ruleRef": "SYN-RULE-1"
		}`,
		commandCandidatePort: `{"tenantId": "SYN-T1", "portRef": "SYN-PORT-01"}`,
		commandDeclarationPath: `{
			"tenantId": "SYN-T1", "pathRef": "SYN-PATH-01", "portRef": "SYN-PORT-01",
			"direction": "IMPORT", "declarationMode": "SYN-MODE-GENERAL"
		}`,
	}
	for command, raw := range cases {
		_, err := commandFor(command, []byte(raw))
		if err == nil {
			t.Fatalf("%s 未拒缺席的 appliesFrom——生效起点没有默认值", command)
		}
		if !strings.Contains(err.Error(), "appliesFrom") {
			t.Fatalf("%s 的拒绝没指名 appliesFrom：%v", command, err)
		}
	}
}

// TestCommandForRejectsBlankObligationContent 证义务项的内容格逐格必填：obligation/
// scope/basis 空白在译装处拒（库的 not_blank CHECK 会拦，但那时答案已滑到未决 3，
// 缺格是用法错误该答 1）。
func TestCommandForRejectsBlankObligationContent(t *testing.T) {
	blankScope := `{
		"tenantId": "SYN-T1", "caseRef": "case-1", "obligation": "duty-1",
		"scope": " ", "state": "CONCLUDED", "basis": "basis-1",
		"appliesFrom": "2026-08-24T01:00:00Z"
	}`
	if _, err := commandFor(commandObligationItem, []byte(blankScope)); err == nil {
		t.Fatalf("空白 scope 要在译装处拒")
	}
}

// TestCommandForRejectsAbsentRequiredFlag 证建案要求的判断格必须显式给：required 缺席
// 时 Go 的零值是 false，静默落成「不要求建案」正是「缺格变成错事实」那类洞，译装以
// 指针分辨「没给」与「给了 false」并拒前者。
func TestCommandForRejectsAbsentRequiredFlag(t *testing.T) {
	absent := `{
		"tenantId": "SYN-T1", "jurisdictionRef": "JURIS/DE", "direction": "EXPORT",
		"procedureRef": "PROC/EXPORT-STANDARD", "basis": "CONTRACT/NO-CASE-V1"
	}`
	_, err := commandFor(commandCaseRequirement, []byte(absent))
	if err == nil {
		t.Fatalf("缺席的 required 要拒，不得静默变成「不要求」")
	}
	if !strings.Contains(err.Error(), "required") {
		t.Fatalf("拒绝没指名 required：%v", err)
	}
}
