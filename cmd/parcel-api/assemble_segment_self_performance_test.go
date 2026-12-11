package main

import (
	"net/http"
	"strconv"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
)

// 本文件对真实 PostgreSQL 证声明本段由本公司自营与解除它两口的生产装配：经操作者渠道「运营决定」能力面走到真编排，成立的那一笔同笔
// 记下按段重算；与采用委托在同一段上互斥。与生产装配的差别只在令牌核验方与操作者册是替身。夹具全为合成（S 级）。

const (
	selfPerformanceDeclarationPath = "/transport-fulfillment-segment-self-performance-declarations"
	selfPerformanceWithdrawalPath  = "/transport-fulfillment-segment-self-performance-withdrawals"
)

// segmentLockForTest 与 selfPerformancesForTest 交真库上的段锁与自营声明册，给直接构造采用编排的用例接上那两样必备的缝。
func segmentLockForTest(t *testing.T, db *bentopg.DB) *tfpostgres.ChargeOccurrences {
	t.Helper()
	occurrences, err := tfpostgres.NewChargeOccurrences(db)
	if err != nil {
		t.Fatal(err)
	}
	return occurrences
}

func selfPerformancesForTest(t *testing.T, db *bentopg.DB) *tfpostgres.SegmentSelfPerformances {
	t.Helper()
	selfPerformances, err := tfpostgres.NewSegmentSelfPerformances(db)
	if err != nil {
		t.Fatal(err)
	}
	return selfPerformances
}

type selfPerformanceEndpoints struct {
	commission  http.Handler
	adoption    http.Handler
	declaration http.Handler
	withdrawal  http.Handler
}

// selfPerformanceKinds 是自营用例里操作者持有的全部决定种类。
var selfPerformanceKinds = []accessidentity.DecisionKind{
	accessidentity.DecisionTransportCommissionSubmission,
	accessidentity.DecisionFulfillmentSegmentCommissionAdoption,
	accessidentity.DecisionFulfillmentSegmentSelfPerformanceDeclaration,
	accessidentity.DecisionFulfillmentSegmentSelfPerformanceWithdrawal,
}

func selfPerformanceFacesForTest(t *testing.T, db *bentopg.DB, kinds ...accessidentity.DecisionKind) selfPerformanceEndpoints {
	t.Helper()
	if len(kinds) == 0 {
		kinds = selfPerformanceKinds
	}
	registerOperationDecisionAdmission(t, db, isolatedSelfAuthority, kinds...)
	admission, err := buildAdmissionScope(db, isolatedSelfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: kinds}, admission)
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		t.Fatal(err)
	}
	commission, err := buildTransportCommissionSubmission(db, documentNumberingComponents(t, db))
	if err != nil {
		t.Fatalf("装配委托提交：%v", err)
	}
	adopter, err := buildSegmentCommissionAdoption(db)
	if err != nil {
		t.Fatalf("装配采用：%v", err)
	}
	declarer, withdrawer, err := buildSegmentSelfPerformance(db)
	if err != nil {
		t.Fatalf("装配自营声明：%v", err)
	}
	return selfPerformanceEndpoints{
		commission:  tfhttp.NewSubmitTransportCommissionEndpoint(decisions.transport, commission),
		adoption:    tfhttp.NewAdoptSegmentCommissionEndpoint(decisions.transport, adopter),
		declaration: tfhttp.NewDeclareSegmentSelfPerformanceEndpoint(decisions.transport, declarer),
		withdrawal:  tfhttp.NewWithdrawSegmentSelfPerformanceEndpoint(decisions.transport, withdrawer),
	}
}

func selfPerformanceDeclarationBody(segment, basis string, after int) string {
	body := `{"segment": "` + segment + `", "basis": "` + basis + `"`
	if after > 0 {
		body += `, "afterGeneration": ` + strconv.Itoa(after)
	}
	return body + `}`
}

func selfPerformanceWithdrawalBody(segment string, generation int) string {
	return `{"segment": "` + segment + `", "generation": ` + strconv.Itoa(generation) + `}`
}

// 声明答 201、回显第一代与声明人，同笔记下按段重算；原样重交答 200 已有、整笔回滚不再记。段正声明着自营时采用答 200
// SEGMENT_SELF_PERFORMED、不落连线。解除答 201、同笔记下重算；之后采用成立，再声明（接在第一代之后）答 200 SEGMENT_COMMISSION_ADOPTED。
func TestSelfPerformanceIsDeclaredAndWithdrawnThroughTheProductionFacesAndAsksForARederive(t *testing.T) {
	db := migratedChargeDB(t)
	endpoints := selfPerformanceFacesForTest(t, db)
	seeded := publishSeededSupplierAgreements(t, db)
	trunk := seeded["SYN-SUPPLIER-TRUNK-CN-SG-01"]
	provider := trunk.Declarations.SupplierAgreementBody.Supplier
	mustPost(t, endpoints.commission, commissionSubmissionPath,
		commissionBody(adoptedChargeCommiss, provider, trunk.ObjectID, trunk.Version, "2026-10-19T08:00:00Z"),
		http.StatusCreated, "COMMISSION_SUBMITTED")
	saveEndedTrunkSegment(t, db)

	declare := selfPerformanceDeclarationBody(adoptedChargeSegment, "SYN 本公司车队跑这一程", 0)
	answer := mustPost(t, endpoints.declaration, selfPerformanceDeclarationPath, declare, http.StatusCreated, "SELF_PERFORMANCE_DECLARED")
	if declared, _ := answer["selfPerformance"].(map[string]any); declared["generation"] != float64(1) || declared["declaredBy"] == "" || declared["declaredBy"] == nil {
		t.Fatalf("声明回显 = %v", answer)
	}
	if !segmentRederiveRequested(t, db, chargeTenant, adoptedChargeSegment) {
		t.Fatal("声明成立的那一笔没有记下按段重算")
	}
	clearSegmentRederives(t, db)
	mustPost(t, endpoints.declaration, selfPerformanceDeclarationPath, declare, http.StatusOK, "EXISTING_SELF_PERFORMANCE")
	if segmentRederiveRequested(t, db, chargeTenant, adoptedChargeSegment) {
		t.Fatal("原样重交也记下了按段重算")
	}

	adopt := adoptionBody(adoptedChargeSegment, adoptedChargeCommiss, provider)
	answer = mustPost(t, endpoints.adoption, adoptionPath, adopt, http.StatusOK, "SEGMENT_SELF_PERFORMED")
	if echoed, _ := answer["selfPerformance"].(map[string]any); echoed["generation"] != float64(1) {
		t.Fatalf("采用被拒的回显 = %v", answer)
	}
	if adoptions, _ := countAdoptionRows(t, db); adoptions != 0 {
		t.Fatalf("自营的段上落了 %d 行采用", adoptions)
	}

	mustPost(t, endpoints.withdrawal, selfPerformanceWithdrawalPath, selfPerformanceWithdrawalBody(adoptedChargeSegment, 1),
		http.StatusCreated, "SELF_PERFORMANCE_WITHDRAWN")
	if !segmentRederiveRequested(t, db, chargeTenant, adoptedChargeSegment) {
		t.Fatal("解除成立的那一笔没有记下按段重算")
	}
	mustPost(t, endpoints.adoption, adoptionPath, adopt, http.StatusCreated, "COMMISSION_ADOPTED")
	answer = mustPost(t, endpoints.declaration, selfPerformanceDeclarationPath,
		selfPerformanceDeclarationBody(adoptedChargeSegment, "SYN 本公司车队跑这一程", 1), http.StatusOK, "SEGMENT_COMMISSION_ADOPTED")
	if adoption, _ := answer["adoption"].(map[string]any); adoption["commission"] != adoptedChargeCommiss {
		t.Fatalf("已采用的段上声明的回显 = %v", answer)
	}
}

// 授予那一半：只持有采用的人进不来声明与解除两口；只持有声明的人进不来解除口。都答 403 OPERATOR_NOT_GRANTED。
func TestTheSelfPerformanceFacesRefuseAnOperatorWithoutTheirGrants(t *testing.T) {
	db := migratedChargeDB(t)
	adoptOnly := selfPerformanceFacesForTest(t, db, accessidentity.DecisionFulfillmentSegmentCommissionAdoption)
	for path, endpoint := range map[string]http.Handler{
		selfPerformanceDeclarationPath: adoptOnly.declaration,
		selfPerformanceWithdrawalPath:  adoptOnly.withdrawal,
	} {
		status, answer := postWithToken(t, endpoint, path, operatorTokenForTests, selfPerformanceWithdrawalBody(adoptedChargeSegment, 1))
		if problem, _ := answer["error"].(map[string]any); status != http.StatusForbidden || problem["code"] != "OPERATOR_NOT_GRANTED" {
			t.Fatalf("%s 无授予 = %d %v", path, status, answer)
		}
	}
	declareOnly := selfPerformanceFacesForTest(t, db, accessidentity.DecisionFulfillmentSegmentSelfPerformanceDeclaration)
	status, answer := postWithToken(t, declareOnly.withdrawal, selfPerformanceWithdrawalPath, operatorTokenForTests,
		selfPerformanceWithdrawalBody(adoptedChargeSegment, 1))
	if problem, _ := answer["error"].(map[string]any); status != http.StatusForbidden || problem["code"] != "OPERATOR_NOT_GRANTED" {
		t.Fatalf("只持有声明的人解除 = %d %v", status, answer)
	}
}
