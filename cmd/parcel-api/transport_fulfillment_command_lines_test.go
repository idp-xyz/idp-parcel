package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
)

// transportCommandLine 是运输履约主链一口的真库取证：怎么用生产装配拼出这一口的端点、一份合成载荷、该答的状态与 outcome。
// 作业事实各口走作业事实渠道（work），运营决定行走操作者渠道的「运营决定」能力面（decisions）——两者都是真渠道，
// 写开关换不了表里任何一行（ADR-0150 决定三）。
type transportCommandLine struct {
	endpoint func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler
	body     string
	status   int
	outcome  string
}

var transportCommandLines = map[string]transportCommandLine{
	// 单对象场外揽收登记：控制证据齐、不指名段——落一版揽收，201 PICKUP_REGISTERED。
	"/transport-fulfillment/offsite-pickups": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			controlFacts, err := buildControlFactOrchestrations(db)
			if err != nil {
				t.Fatalf("装配控制事实编排：%v", err)
			}
			return tfhttp.NewRegisterOffsitePickupEndpoint(work, controlFacts.pickupRegistration)
		},
		body: `{"object":"SYN-PARCEL-08-01","task":"SYN-TASK-08-01","attempt":"SYN-ATTEMPT-08-01","place":"SYN-PLACE/shipper-dock-01",` +
			`"control":"SYN-CONTROL/signed-pickup-01","executedBy":"SYN-COURIER-08","occurredAt":"2026-09-24T08:30:00+08:00"}`,
		status:  http.StatusCreated,
		outcome: "PICKUP_REGISTERED",
	},
	// 一次到访多对象揽收执行：一件揽到手带控制依据、不指名段——落一次到访结果，201 ATTEMPT_RECORDED。
	"/transport-fulfillment/offsite-pickup-attempts": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			controlFacts, err := buildControlFactOrchestrations(db)
			if err != nil {
				t.Fatalf("装配控制事实编排：%v", err)
			}
			return tfhttp.NewPerformOffsitePickupEndpoint(work, controlFacts.pickupAttempt)
		},
		body: `{"sourceId":"SYN-DEVICE-08/attempt-01","task":"SYN-TASK-08-02","attempt":"SYN-ATTEMPT-08-02","executedBy":"SYN-COURIER-08",` +
			`"place":"SYN-PLACE/shipper-dock-02","plannedFrom":"2026-09-24T08:00:00+08:00","plannedTo":"2026-09-24T10:00:00+08:00",` +
			`"arrivedAt":"2026-09-24T08:40:00+08:00","evidence":"SYN-EVIDENCE/visit-02","objects":[{"object":"SYN-PARCEL-08-02",` +
			`"outcome":"PICKED_UP","control":"SYN-CONTROL/signed-02","occurredAt":"2026-09-24T08:45:00+08:00"}]}`,
		status:  http.StatusCreated,
		outcome: "ATTEMPT_RECORDED",
	},
	// 承运商首次有效收寄的显式判断：承运商揽收扫描一条、表达取得控制、承运主体给引用。生产装配的承运主体目录读 PC 的真
	// 身份登记册，合成承运方没在册，判断如实落成`待确认`（IDENTITY_NOT_REGISTERED）——形成了的业务答案，200。
	"/transport-fulfillment-carrier-first-effective-pickup-judgments": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			judge, _, err := buildCarrierPickupJudgment(db)
			if err != nil {
				t.Fatalf("装配承运商收寄判断编排：%v", err)
			}
			return tfhttp.NewJudgeCarrierFirstEffectivePickupEndpoint(decisions, judge)
		},
		body: `{"object":"SYN-PARCEL-08-04","source":"CARRIER_PICKUP_SCAN","evidenceReference":"SYN-SCAN-08-04","evidenceVersion":"v1",` +
			`"expressesControl":true,"occurredAt":"2026-09-24T11:00:00+08:00","carrierKind":"EXTERNAL_PARTY","carrierReference":"SYN-PARTY/carrier-08"}`,
		status:  http.StatusOK,
		outcome: "PICKUP_PENDING",
	},
	// 交接判断首登：结论已交接、两侧证据与规则齐、不带依据（依据只属拒收与待确认）、不指名段——落一版交接，
	// 201 HANDOVER_REGISTERED。
	"/transport-fulfillment/handovers": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			controlFacts, err := buildControlFactOrchestrations(db)
			if err != nil {
				t.Fatalf("装配控制事实编排：%v", err)
			}
			return tfhttp.NewRegisterTransportHandoverEndpoint(work, controlFacts.handover)
		},
		body: `{"object":"SYN-PARCEL-08-05","scope":"SYN-SCOPE/hub-dock-05","releasedBy":"SYN-PARTY/hub-08","receivedBy":"SYN-PARTY/linehaul-08",` +
			`"verdict":"HANDED_OVER","releasingEvidence":"SYN-EVIDENCE/release-05","receivingEvidence":"SYN-EVIDENCE/receive-05",` +
			`"rule":"SYN-RULE/handover@v1","version":"v1","judgedAt":"2026-09-24T13:00:00+08:00"}`,
		status:  http.StatusCreated,
		outcome: "HANDOVER_REGISTERED",
	},
	// 自营执行方的到达事实：到达不受门禁管（门禁只约束装载出发），不带 gateRequired / gateClearance——落一条移动事实，201 MOVEMENT_FACT_RECORDED。
	// 来源格是作业事实这一面注入的产品常量 SELF_OPERATED，不在载荷里。
	"/transport-fulfillment/movement-facts": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			movement, err := buildMovementFactOrchestration(db)
			if err != nil {
				t.Fatalf("装配移动事实编排：%v", err)
			}
			return tfhttp.NewRecordMovementFactEndpoint(work, movement)
		},
		body: `{"fact":"SYN-MOVE-08-06","schedule":"SYN-SCHEDULE/linehaul-06","kind":"ARRIVAL","location":"SYN-NODE-SIN-HUB",` +
			`"version":"v1","occurredAt":"2026-09-24T18:00:00+08:00"}`,
		status:  http.StatusCreated,
		outcome: "MOVEMENT_FACT_RECORDED",
	},
	// 授权角色建立派送任务：工作范围齐——立一个任务，201 DISPATCH_TASK_OPENED。
	"/transport-fulfillment-dispatch-task-registrations": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			segmentOps, err := buildSegmentOperations(db)
			if err != nil {
				t.Fatalf("装配段运营编排：%v", err)
			}
			return tfhttp.NewOpenDispatchTaskEndpoint(decisions, segmentOps.opener)
		},
		body: `{"task":"SYN-DISPATCH-08-07","kind":"DELIVERY","objects":["SYN-PARCEL-08-07"],"place":"SYN-PLACE/consignee-07",` +
			`"windowFrom":"2026-09-25T09:00:00+08:00","windowTo":"2026-09-25T12:00:00+08:00","conditions":"SYN-CONDITION/signature-required",` +
			`"openedAt":"2026-09-24T20:00:00+08:00"}`,
		status:  http.StatusCreated,
		outcome: "DISPATCH_TASK_OPENED",
	},
	// 派送发起的一拍：段不在册——执行器如实答`不是触发事实`（SEGMENT_NOT_FOUND），形成了的业务答案，200。
	"/transport-fulfillment-delivery-dispatch-triggers": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			trigger, err := buildDeliveryDispatchTrigger(db)
			if err != nil {
				t.Fatalf("装配派送发起执行器：%v", err)
			}
			return tfhttp.NewTriggerDeliveryDispatchEndpoint(decisions, trigger)
		},
		body:    `{"segment":"SYN-SEGMENT-08-09","object":"SYN-PARCEL-08-09","occurredAt":"2026-09-25T07:00:00+08:00"}`,
		status:  http.StatusOK,
		outcome: "NOT_A_DELIVERY_TRIGGER",
	},
	// 按派送待形成册批量重问：空库里册上没有待形成的——问过了、零件，200。
	"/transport-fulfillment-delivery-dispatch-reasks": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			reask, err := buildDeliveryDispatchReask(db)
			if err != nil {
				t.Fatalf("装配按册重问：%v", err)
			}
			return tfhttp.NewReaskDeliveryDispatchesEndpoint(decisions, reask)
		},
		body:    `{"scope":"ALL","limit":10}`,
		status:  http.StatusOK,
		outcome: "PENDING_DELIVERY_DISPATCHES_REASKED",
	},
	// 交付生效首登：各格齐，但指名的派送尝试不在册。交付只能落在已登记的派送尝试结果上（「一个入口同时造尝试和造交付，
	// 就没有东西拦得住先声称到过场再声称交付成功」），编排如实答`未受理`，200。尝试登记之后交付走得过去，见
	// TestARecordedDeliveryAttemptLetsTheEffectiveDeliveryThrough。
	"/transport-fulfillment/deliveries": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			delivery, err := buildDeliveryOrchestration(db)
			if err != nil {
				t.Fatalf("装配交付编排：%v", err)
			}
			return tfhttp.NewRegisterEffectiveDeliveryEndpoint(work, delivery)
		},
		body: `{"attempt":"SYN-ATTEMPT-08-10","object":"SYN-PARCEL-08-10","method":"HANDED_TO_RECIPIENT",` +
			`"recipient":"SYN-RECIPIENT/consignee-10","proof":"SYN-POD/signature-10"}`,
		status:  http.StatusOK,
		outcome: "SOURCE_NOT_ACCEPTED",
	},
	// 派送尝试登记（票 product-strategy-boundary/19）：指名的派送任务不在册——编排如实答 DELIVERY_TASK_NOT_OPEN，形成了的
	// 业务答案，200。表里各行互不依赖、顺序不定，所以这一行不借上面建任务那一行；任务在册时的首登见下面那条链。
	"/transport-fulfillment/delivery-attempts": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			attempts, err := buildDeliveryAttemptOrchestration(db)
			if err != nil {
				t.Fatalf("装配派送尝试编排：%v", err)
			}
			return tfhttp.NewRecordDeliveryAttemptEndpoint(work, attempts)
		},
		body: `{"task":"SYN-DISPATCH-08-13","attempt":"SYN-DELIVERY-ATTEMPT-08-13","executedBy":"SYN-COURIER-08",` +
			`"place":"SYN-PLACE/consignee-13","plannedFrom":"2026-09-25T09:00:00+08:00","plannedTo":"2026-09-25T12:00:00+08:00",` +
			`"arrivedAt":"2026-09-25T10:00:00+08:00","evidence":"SYN-EVIDENCE/arrival-13",` +
			`"objects":[{"object":"SYN-PARCEL-08-13","outcome":"DELIVERED","occurredAt":"2026-09-25T10:05:00+08:00"}]}`,
		status:  http.StatusOK,
		outcome: "DELIVERY_TASK_NOT_OPEN",
	},
	// 关段声明：段不在册——编排如实答 SEGMENT_NOT_FOUND，形成了的业务答案，200。
	"/transport-fulfillment-segment-closures": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			segmentOps, err := buildSegmentOperations(db)
			if err != nil {
				t.Fatalf("装配段运营编排：%v", err)
			}
			return tfhttp.NewCloseFulfillmentSegmentEndpoint(decisions, segmentOps.closer)
		},
		body:    `{"segment":"SYN-SEGMENT-08-11","closedAt":"2026-09-25T20:00:00+08:00"}`,
		status:  http.StatusOK,
		outcome: "SEGMENT_NOT_FOUND",
	},
	// 自动关段规则：从没登过就停用——编排答`未受理`，200。登成的那一格由派发进程的自动关段测试走。
	"/transport-fulfillment-segment-auto-closure-rule-registrations": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			registrar, err := buildSegmentAutoClosureRuleRegistration(db)
			if err != nil {
				t.Fatalf("装配自动关段规则登记：%v", err)
			}
			return tfhttp.NewRegisterSegmentAutoClosureRuleEndpoint(decisions, registrar)
		},
		body:    `{"enabled":false,"quietHours":0,"afterVersion":0}`,
		status:  http.StatusOK,
		outcome: "INPUT_NOT_ACCEPTED",
	},
	// 有效时间显式判断：指名的轨迹事实不在册（外部轨迹只经 TrackingSource 入站口进，本表不开那条路）——编排如实答
	// `未受理`，形成了的业务答案，200。
	"/transport-fulfillment-effective-time-judgments": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			judge, err := buildEffectiveTimeJudgment(db)
			if err != nil {
				t.Fatalf("装配有效时间判断编排：%v", err)
			}
			return tfhttp.NewJudgeEffectiveTimeEndpoint(decisions, judge)
		},
		body:    `{"fact":"SYN-TRACKING-FACT-08-12","effectiveAt":"2026-09-24T16:00:00+08:00"}`,
		status:  http.StatusOK,
		outcome: "INPUT_NOT_ACCEPTED",
	},
	// 设备出发前门禁问询（ADR-0219）：班次不在册、段没声明，问到的读数停在本侧答未决——问询照样形成答案，200
	// DEPARTURE_GATE_PREVIEWED；只读，不落任何东西。
	"/transport-fulfillment/departure-gate-previews": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			preview, err := buildDepartureGatePreview(db)
			if err != nil {
				t.Fatalf("装配出发前问询：%v", err)
			}
			return tfhttp.NewPreviewDepartureGateEndpoint(work, preview)
		},
		body:    `{"schedule":"SYN-SCHEDULE/linehaul-06","departsAt":"2026-09-24T14:00:00+08:00"}`,
		status:  http.StatusOK,
		outcome: "DEPARTURE_GATE_PREVIEWED",
	},
	// 派送出发前的交付门禁问询（ADR-0238）：对象此刻不在任何段里，问到的读数停在本侧答未决——问询照样形成答案，200
	// DELIVERY_GATE_PREVIEWED；只读，不落任何东西。
	"/transport-fulfillment/delivery-gate-previews": {
		endpoint: func(t *testing.T, db *bentopg.DB, decisions *tfhttp.OperatorDecisionIntake, work *tfhttp.WorkFactCommandIntake) http.Handler {
			preview, err := buildDeliveryGatePreview(db)
			if err != nil {
				t.Fatalf("装配交付前问询：%v", err)
			}
			return tfhttp.NewPreviewDeliveryGateEndpoint(work, preview)
		},
		body:    `{"object":"SYN-PARCEL-08-10","deliversAt":"2026-09-24T15:30:00+08:00"}`,
		status:  http.StatusOK,
		outcome: "DELIVERY_GATE_PREVIEWED",
	},
}

// operationDecisionTransportFaces 是本表里走「运营决定」各口的决定种类。
var operationDecisionTransportFaces = []accessidentity.DecisionKind{
	accessidentity.DecisionSegmentClosure,
	accessidentity.DecisionDispatchTaskRegistration,
	accessidentity.DecisionEffectiveTimeJudgment,
	accessidentity.DecisionCarrierFirstEffectivePickupJudgment,
	accessidentity.DecisionDeliveryDispatchReask,
}

// operatorDecisionTransportForTest 装 TF 运营决定口的操作者渠道 Intake，准入走生产的准入范围桥（ADR-0180）：
// operationDecisionTransportFaces 里每种决定各登一行对照与本产品的权威区间（与演示种子同一种登法），合成操作者持有这几种
// 授予。与生产装配的差别只在核验方与操作者册是替身——令牌签发归演示发行方，操作者册的真库往返另有 accessidentity 的用例。
func operatorDecisionTransportForTest(t *testing.T, db *bentopg.DB) *tfhttp.OperatorDecisionIntake {
	t.Helper()
	registerOperationDecisionAdmission(t, db, isolatedSelfAuthority, operationDecisionTransportFaces...)
	admission, err := buildAdmissionScope(db, isolatedSelfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: operationDecisionTransportFaces}, admission)
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		t.Fatal(err)
	}
	return decisions.transport
}

// Covers: 票 operator-channel/15 完成判据「越过 Intake 之后：TF 各口答业务结果」——作业事实行走作业事实渠道（作业事实登记授予 +
// 在用设备），运营决定行走操作者渠道（决定授予 + 准入对照 + 本产品区间），越过 Intake 都答业务结果；写开关换不了这几行
// （ADR-0150 决定三）。编排走生产装配，中间是生产的端点构造函数。每口另投一份带 tenantId 的载荷，Intake 就拒、不带 outcome。
// 测试输入是合成数据，只记 `S`。
func TestTransportFulfillmentCommandLinesAnswerBusinessOutcomesAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	decisions := operatorDecisionTransportForTest(t, db)
	work := workFactTransportForTest(t)

	for pattern, line := range transportCommandLines {
		t.Run(pattern, func(t *testing.T) {
			endpoint := line.endpoint(t, db, decisions, work)
			post := func(body string) *httptest.ResponseRecorder {
				recorder := httptest.NewRecorder()
				request := httptest.NewRequest(http.MethodPost, pattern, strings.NewReader(body))
				// 作业事实口要的作用域与设备头，运营决定口不读；两种口共用一份出示，令牌是同一个合成操作者的。
				stampWorkFact(request, "OFFSITE", "SYN-OFFSITE-01", "SYN-DEVICE-OFFSITE")
				endpoint.ServeHTTP(recorder, request)
				return recorder
			}

			answered := post(line.body)
			if answered.Code != line.status || registrationOutcome(t, answered) != line.outcome {
				t.Fatalf("合成载荷答 %d %s，want %d %s", answered.Code, answered.Body.String(), line.status, line.outcome)
			}

			selfReported := post(`{"tenantId":"SYN-TENANT-01",` + strings.TrimPrefix(line.body, "{"))
			if selfReported.Code != http.StatusBadRequest || problemCode(t, selfReported) != "MALFORMED_REQUEST" {
				t.Fatalf("带 tenantId 的载荷答 %d %s，want 400 MALFORMED_REQUEST", selfReported.Code, selfReported.Body.String())
			}
			assertNoOutcome(t, selfReported, pattern)
		})
	}
}

// Covers: 票 product-strategy-boundary/19 完成判据「登记一次妥投结果后，交付不再答 SOURCE_NOT_ACCEPTED」——
// psb/05 格 12 的停点。建任务走操作者渠道（运营决定）；登记派送尝试与交付生效走作业事实渠道，租户都是 SYN-TENANT-01。
// 尝试登记之前交付答`未受理`，登记一次妥投之后同一份交付落成 DELIVERY_REGISTERED。测试输入是合成数据，只记 `S`。
func TestARecordedDeliveryAttemptLetsTheEffectiveDeliveryThrough(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	decisions := operatorDecisionTransportForTest(t, db)
	work := workFactTransportForTest(t)
	segmentOps, err := buildSegmentOperations(db)
	if err != nil {
		t.Fatalf("装配段运营编排：%v", err)
	}
	attempts, err := buildDeliveryAttemptOrchestration(db)
	if err != nil {
		t.Fatalf("装配派送尝试编排：%v", err)
	}
	delivery, err := buildDeliveryOrchestration(db)
	if err != nil {
		t.Fatalf("装配交付编排：%v", err)
	}
	post := func(endpoint http.Handler, pattern, body string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, pattern, strings.NewReader(body))
		stampWorkFact(request, "OFFSITE", "SYN-OFFSITE-01", "SYN-DEVICE-OFFSITE")
		recorder := httptest.NewRecorder()
		endpoint.ServeHTTP(recorder, request)
		return recorder
	}
	step := func(name string, answered *httptest.ResponseRecorder, status int, outcome string) {
		t.Helper()
		if answered.Code != status || registrationOutcome(t, answered) != outcome {
			t.Fatalf("%s：答 %d %s，want %d %s", name, answered.Code, answered.Body.String(), status, outcome)
		}
	}
	deliveryEndpoint := tfhttp.NewRegisterEffectiveDeliveryEndpoint(work, delivery)
	const deliveryBody = `{"attempt":"SYN-DELIVERY-ATTEMPT-19-01","object":"SYN-PARCEL-19-01","method":"HANDED_TO_RECIPIENT",` +
		`"recipient":"SYN-RECIPIENT/consignee-19","proof":"SYN-POD/signature-19"}`

	step("尝试登记之前的交付",
		post(deliveryEndpoint, "/transport-fulfillment/deliveries", deliveryBody),
		http.StatusOK, "SOURCE_NOT_ACCEPTED")

	step("建派送任务",
		post(tfhttp.NewOpenDispatchTaskEndpoint(decisions, segmentOps.opener), "/transport-fulfillment-dispatch-task-registrations",
			`{"task":"SYN-DISPATCH-19-01","kind":"DELIVERY","objects":["SYN-PARCEL-19-01"],"place":"SYN-PLACE/consignee-19",`+
				`"windowFrom":"2026-09-25T09:00:00+08:00","windowTo":"2026-09-25T12:00:00+08:00",`+
				`"conditions":"SYN-CONDITION/signature-required","openedAt":"2026-09-24T20:00:00+08:00"}`),
		http.StatusCreated, "DISPATCH_TASK_OPENED")

	step("登记一次妥投",
		post(tfhttp.NewRecordDeliveryAttemptEndpoint(work, attempts), "/transport-fulfillment/delivery-attempts",
			`{"task":"SYN-DISPATCH-19-01","attempt":"SYN-DELIVERY-ATTEMPT-19-01","executedBy":"SYN-COURIER-19",`+
				`"place":"SYN-PLACE/consignee-19","plannedFrom":"2026-09-25T09:00:00+08:00","plannedTo":"2026-09-25T12:00:00+08:00",`+
				`"arrivedAt":"2026-09-25T10:00:00+08:00","evidence":"SYN-EVIDENCE/arrival-19",`+
				`"objects":[{"object":"SYN-PARCEL-19-01","outcome":"DELIVERED","occurredAt":"2026-09-25T10:05:00+08:00"}]}`),
		http.StatusCreated, "ATTEMPT_RECORDED")

	step("尝试登记之后的交付",
		post(deliveryEndpoint, "/transport-fulfillment/deliveries", deliveryBody),
		http.StatusCreated, "DELIVERY_REGISTERED")
}
