package tfhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

var catalogueBaseAt = time.Date(2026, 8, 28, 9, 0, 0, 0, time.UTC)

// grantedCatalogueIntake 装出「认证已就位」的接入面：作用域与页大小都来自它，不读
// 请求内容。生产装配点上的是 OperatorOperationsReadIntake；这个替身跳过认证，只为
// 隔离验证端点的转写。
type grantedCatalogueIntake struct {
	tenant string
	limit  int
}

func (intake grantedCatalogueIntake) IntakeCatalogueQuery(
	_ context.Context, _ *http.Request,
) (tfhttp.CatalogueQuery, error) {
	reference, err := domain.NewOperationsScopeReference("OPS-SCOPE-1")
	if err != nil {
		return tfhttp.CatalogueQuery{}, err
	}
	tenant, err := domain.NewTenantID(intake.tenant)
	if err != nil {
		return tfhttp.CatalogueQuery{}, err
	}
	scope, err := domain.NewOperationsQueryScope(reference, tenant, customerscope.All())
	if err != nil {
		return tfhttp.CatalogueQuery{}, err
	}
	return tfhttp.CatalogueQuery{Scope: scope, Limit: intake.limit}, nil
}

func grantedIntake() grantedCatalogueIntake {
	return grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}
}

type failingCatalogueIntake struct{ err error }

func (intake failingCatalogueIntake) IntakeCatalogueQuery(
	_ context.Context, _ *http.Request,
) (tfhttp.CatalogueQuery, error) {
	return tfhttp.CatalogueQuery{}, intake.err
}

// unreachableReviewCatalogue 断言读口未被触到：传输形状的拒绝与未配置格都发生在
// 读库之前。一个类型实现全部读口——同一道分界，替身分设只会让它看起来能只守一半。
type unreachableReviewCatalogue struct{ t *testing.T }

func (stub unreachableReviewCatalogue) refuse(register string) {
	stub.t.Helper()
	stub.t.Fatalf("a refused request reached the %s register", register)
}

func (stub unreachableReviewCatalogue) ListTransportSchedules(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.TransportScheduleCatalogueRow], error) {
	stub.refuse("transport schedule")
	return cataloguepage.Result[ports.TransportScheduleCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListScheduleTemplates(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.ScheduleTemplateCatalogueRow], error) {
	stub.refuse("schedule template")
	return cataloguepage.Result[ports.ScheduleTemplateCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListCapacityPools(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.CapacityPoolCatalogueRow], error) {
	stub.refuse("capacity pool")
	return cataloguepage.Result[ports.CapacityPoolCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListTransportHandovers(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.TransportHandoverCatalogueRow], error) {
	stub.refuse("transport handover")
	return cataloguepage.Result[ports.TransportHandoverCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListEffectiveDeliveries(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.EffectiveDeliveryCatalogueRow], error) {
	stub.refuse("effective delivery")
	return cataloguepage.Result[ports.EffectiveDeliveryCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListCarrierMasterDocuments(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.CarrierMasterDocumentCatalogueRow], error) {
	stub.refuse("carrier master document")
	return cataloguepage.Result[ports.CarrierMasterDocumentCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListTransportPreparations(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.TransportPreparationCatalogueRow], error) {
	stub.refuse("transport preparation")
	return cataloguepage.Result[ports.TransportPreparationCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListDeliveryDispatchPendings(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveryDispatchPendingRecord], error) {
	stub.refuse("delivery dispatch pending")
	return cataloguepage.Result[ports.DeliveryDispatchPendingRecord]{}, nil
}

func (stub unreachableReviewCatalogue) ListDeliveryDispatchReaskCadences(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveryDispatchReaskCadenceRecord], error) {
	stub.refuse("delivery dispatch reask cadence")
	return cataloguepage.Result[ports.DeliveryDispatchReaskCadenceRecord]{}, nil
}

func (stub unreachableReviewCatalogue) ListActualFulfillmentUnformed(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.ActualFulfillmentUnformedRecord], error) {
	stub.refuse("actual fulfillment unformed")
	return cataloguepage.Result[ports.ActualFulfillmentUnformedRecord]{}, nil
}

func (stub unreachableReviewCatalogue) ListBookingRequests(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.BookingRequestCatalogueRow], error) {
	stub.refuse("booking request")
	return cataloguepage.Result[ports.BookingRequestCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListBookingAnswerBounces(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.BookingAnswerBounceCatalogueRow], error) {
	stub.refuse("booking answer bounce")
	return cataloguepage.Result[ports.BookingAnswerBounceCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListOpenDeliveryTasks(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.OpenDeliveryTaskRow], error) {
	stub.refuse("open delivery task")
	return cataloguepage.Result[ports.OpenDeliveryTaskRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListDeliveredAttempts(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveredAttemptRow], error) {
	stub.refuse("delivered attempt")
	return cataloguepage.Result[ports.DeliveredAttemptRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListDeliveryStandings(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveryStandingRow], error) {
	stub.refuse("delivery standing")
	return cataloguepage.Result[ports.DeliveryStandingRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListHandoverSheets(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.HandoverSheetRow], error) {
	stub.refuse("handover sheet")
	return cataloguepage.Result[ports.HandoverSheetRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListPendingAttemptResults(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.PendingAttemptResultRow], error) {
	stub.refuse("pending attempt result")
	return cataloguepage.Result[ports.PendingAttemptResultRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListActualFulfillmentSegments(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.ActualFulfillmentSegmentCatalogueRow], error) {
	stub.refuse("actual fulfillment segment")
	return cataloguepage.Result[ports.ActualFulfillmentSegmentCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListFulfillmentParticipations(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.FulfillmentParticipationCatalogueRow], error) {
	stub.refuse("fulfillment participation")
	return cataloguepage.Result[ports.FulfillmentParticipationCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListActualCarrierJudgmentVersions(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.ActualCarrierJudgmentVersionRow], error) {
	stub.refuse("actual carrier judgment")
	return cataloguepage.Result[ports.ActualCarrierJudgmentVersionRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListSegmentCommissionAdoptions(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.SegmentCommissionAdoptionCatalogueRow], error) {
	stub.refuse("segment commission adoption")
	return cataloguepage.Result[ports.SegmentCommissionAdoptionCatalogueRow]{}, nil
}

func (stub unreachableReviewCatalogue) ListSegmentAutoClosureRules(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[domain.SegmentAutoClosureRule], error) {
	stub.refuse("segment auto closure rule")
	return cataloguepage.Result[domain.SegmentAutoClosureRule]{}, nil
}

// stubReviewCatalogue 是各本册子的读口替身，记下读口收到的键与查询对象。答复的总数即给定的行数，next 是给定的下一游标。
type stubReviewCatalogue struct {
	schedules        []ports.TransportScheduleCatalogueRow
	templates        []ports.ScheduleTemplateCatalogueRow
	pools            []ports.CapacityPoolCatalogueRow
	handovers        []ports.TransportHandoverCatalogueRow
	deliveries       []ports.EffectiveDeliveryCatalogueRow
	masterDocuments  []ports.CarrierMasterDocumentCatalogueRow
	preparations     []ports.TransportPreparationCatalogueRow
	pendings         []ports.DeliveryDispatchPendingRecord
	cadences         []ports.DeliveryDispatchReaskCadenceRecord
	unformed         []ports.ActualFulfillmentUnformedRecord
	bookings         []ports.BookingRequestCatalogueRow
	bounces          []ports.BookingAnswerBounceCatalogueRow
	pendingResults   []ports.PendingAttemptResultRow
	openTasks        []ports.OpenDeliveryTaskRow
	delivered        []ports.DeliveredAttemptRow
	standings        []ports.DeliveryStandingRow
	sheets           []ports.HandoverSheetRow
	segments         []ports.ActualFulfillmentSegmentCatalogueRow
	participations   []ports.FulfillmentParticipationCatalogueRow
	judgments        []ports.ActualCarrierJudgmentVersionRow
	adoptions        []ports.SegmentCommissionAdoptionCatalogueRow
	autoClosureRules []domain.SegmentAutoClosureRule
	facets           cataloguepage.Facets
	next             string
	err              error

	gotTenant string
	gotLimit  int
	gotQuery  cataloguepage.Query
}

// stubPage 记下读口收到的键，交回给定的行。
func stubPage[Row any](
	stub *stubReviewCatalogue, tenant domain.TenantID, limit int, query cataloguepage.Query, rows []Row,
) (cataloguepage.Result[Row], error) {
	stub.gotTenant, stub.gotLimit, stub.gotQuery = tenant.String(), limit, query
	if stub.err != nil {
		return cataloguepage.Result[Row]{}, stub.err
	}
	return cataloguepage.Result[Row]{Rows: rows, Next: stub.next, Total: int64(len(rows)), Facets: stub.facets}, nil
}

func (stub *stubReviewCatalogue) ListTransportSchedules(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.TransportScheduleCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.schedules)
}

func (stub *stubReviewCatalogue) ListScheduleTemplates(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.ScheduleTemplateCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.templates)
}

func (stub *stubReviewCatalogue) ListCapacityPools(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.CapacityPoolCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.pools)
}

func (stub *stubReviewCatalogue) ListTransportHandovers(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.TransportHandoverCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.handovers)
}

func (stub *stubReviewCatalogue) ListEffectiveDeliveries(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.EffectiveDeliveryCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.deliveries)
}

func (stub *stubReviewCatalogue) ListCarrierMasterDocuments(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.CarrierMasterDocumentCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.masterDocuments)
}

func (stub *stubReviewCatalogue) ListTransportPreparations(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.TransportPreparationCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.preparations)
}

func (stub *stubReviewCatalogue) ListDeliveryDispatchPendings(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveryDispatchPendingRecord], error) {
	return stubPage(stub, tenant, limit, query, stub.pendings)
}

func (stub *stubReviewCatalogue) ListDeliveryDispatchReaskCadences(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveryDispatchReaskCadenceRecord], error) {
	return stubPage(stub, tenant, limit, query, stub.cadences)
}

func (stub *stubReviewCatalogue) ListActualFulfillmentUnformed(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.ActualFulfillmentUnformedRecord], error) {
	return stubPage(stub, tenant, limit, query, stub.unformed)
}

func (stub *stubReviewCatalogue) ListBookingRequests(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.BookingRequestCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.bookings)
}

func (stub *stubReviewCatalogue) ListBookingAnswerBounces(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.BookingAnswerBounceCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.bounces)
}

func (stub *stubReviewCatalogue) ListOpenDeliveryTasks(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.OpenDeliveryTaskRow], error) {
	return stubPage(stub, tenant, limit, query, stub.openTasks)
}

func (stub *stubReviewCatalogue) ListDeliveredAttempts(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveredAttemptRow], error) {
	return stubPage(stub, tenant, limit, query, stub.delivered)
}

func (stub *stubReviewCatalogue) ListDeliveryStandings(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveryStandingRow], error) {
	return stubPage(stub, tenant, limit, query, stub.standings)
}

func (stub *stubReviewCatalogue) ListHandoverSheets(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.HandoverSheetRow], error) {
	return stubPage(stub, tenant, limit, query, stub.sheets)
}

func (stub *stubReviewCatalogue) ListPendingAttemptResults(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.PendingAttemptResultRow], error) {
	return stubPage(stub, tenant, limit, query, stub.pendingResults)
}

func (stub *stubReviewCatalogue) ListActualFulfillmentSegments(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.ActualFulfillmentSegmentCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.segments)
}

func (stub *stubReviewCatalogue) ListFulfillmentParticipations(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.FulfillmentParticipationCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.participations)
}

func (stub *stubReviewCatalogue) ListActualCarrierJudgmentVersions(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.ActualCarrierJudgmentVersionRow], error) {
	return stubPage(stub, tenant, limit, query, stub.judgments)
}

func (stub *stubReviewCatalogue) ListSegmentCommissionAdoptions(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.SegmentCommissionAdoptionCatalogueRow], error) {
	return stubPage(stub, tenant, limit, query, stub.adoptions)
}

func (stub *stubReviewCatalogue) ListSegmentAutoClosureRules(
	_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[domain.SegmentAutoClosureRule], error) {
	return stubPage(stub, tenant, limit, query, stub.autoClosureRules)
}

func recordsEndpoint(register *stubReviewCatalogue) http.Handler {
	return tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(grantedIntake(), register)
}

// serveGet 打一份 GET 进端点，交回记录器。problemCode 与 assertNoOutcome 两个助手
// 已在 unconfigured_intake_test.go（同包），此处复用不另立。
func serveGet(handler http.Handler, target string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, target, nil))
	return response
}

// arrayAt 取出答复里某个数组键的原文，用来分辨空数组与 null。
func arrayAt(t *testing.T, response *httptest.ResponseRecorder, key string) string {
	t.Helper()
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &fields); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	raw, present := fields[key]
	if !present {
		t.Fatalf("答复缺 %q 键：%s", key, response.Body.String())
	}
	return string(raw)
}

var fulfillmentRegistries = []string{
	"transport-schedule", "transport-schedule-template", "capacity-pool", "transport-handover", "effective-delivery",
	"carrier-master-document", "transport-preparation", "delivery-dispatch-pending", "delivery-dispatch-reask-cadence",
	"actual-fulfillment-unformed", "booking-request", "booking-answer-bounce", "pending-attempt-result",
	"actual-fulfillment-segment", "fulfillment-participation", "actual-carrier-judgment", "segment-commission-adoption",
	"segment-auto-closure-rule",
	"open-delivery-task", "delivered-attempt",
}

const fulfillmentTarget = "/transport-fulfillment-records?registry=transport-schedule"

// Covers: ADR-0022 — 方法不对不是业务答案：405 + Allow，读口不被触到。
func TestTransportFulfillmentRecordsQueryRefusesNonGetMethods(t *testing.T) {
	endpoint := tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(
		grantedIntake(), unreachableReviewCatalogue{t: t},
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, httptest.NewRequest(http.MethodPost, fulfillmentTarget, nil))

	if response.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusMethodNotAllowed)
	}
	if allow := response.Header().Get("Allow"); allow != http.MethodGet {
		t.Fatalf("Allow = %q, want GET", allow)
	}
}

// Covers: ADR-0055/ADR-0077 Decision 三 — 未配置 Intake 一律 403 +
// ACCESS_CHANNEL_NOT_CONFIGURED，各本册子一致，读口不被触到，不带业务结果格。答复不随请求内容变
// （spec「端点先 Intake、后解码查询参数」）：册名缺席、为空或不在封闭集里，查询参数写错、挡回册的筛选立不起来，
// 都同答 403——没有凭据的调用方探不出册名封闭集，也探不出各册开放了哪些查询维度。
func TestUnconfiguredIntakeRefusesEveryTransportFulfillmentRecordsRequest(t *testing.T) {
	endpoint := tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(
		tfhttp.UnconfiguredIntake{}, unreachableReviewCatalogue{t: t},
	)
	queries := []string{
		"", "?registry=", "?registry=unknown", "?registry=transport-manifest",
		"?registry=booking-answer-bounce&booking=%20", "?registry=booking-answer-bounce&source=",
	}
	for _, registry := range fulfillmentRegistries {
		query := "?registry=" + registry
		queries = append(queries, query, query+"&unknown=1", query+"&sort=nope", query+"&after=not-a-cursor",
			query+"&tenant=SYN-TENANT-09", query+"&limit=999")
	}
	for _, query := range queries {
		t.Run(query, func(t *testing.T) {
			response := serveGet(endpoint, "/transport-fulfillment-records"+query)

			if response.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want %d", response.Code, http.StatusForbidden)
			}
			if got := problemCode(t, response); got != "ACCESS_CHANNEL_NOT_CONFIGURED" {
				t.Fatalf("code = %q, want ACCESS_CHANNEL_NOT_CONFIGURED", got)
			}
			assertNoOutcome(t, response)
		})
	}
}

// Covers: 分派参数的封闭集 — 未知册名、空册名都是坏请求（400），读口不被触到。运输
// 舱单在存储上没有登记册，它的名字在封闭集之外：没有表就没有读法；总单立册之前用过
// 的泛名 `transport-document` 也不是册名——册名指一本表，不指一个页面分区。
func TestTransportFulfillmentRecordsQueryRejectsUnknownRegistries(t *testing.T) {
	endpoint := tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(
		grantedIntake(), unreachableReviewCatalogue{t: t},
	)
	for _, registry := range []string{"", "?registry=", "?registry=unknown", "?registry=transport-schedules", "?registry=transport-document", "?registry=transport-manifest"} {
		t.Run(registry, func(t *testing.T) {
			response := serveGet(endpoint, "/transport-fulfillment-records"+registry)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want %d（%s）", response.Code, http.StatusBadRequest, response.Body.String())
			}
			if got := problemCode(t, response); got != "MALFORMED_REQUEST" {
				t.Fatalf("code = %q, want MALFORMED_REQUEST", got)
			}
			assertNoOutcome(t, response)
		})
	}
}

// Covers: 门的次序（spec「端点先 Intake、后解码查询参数」）— 渠道先于册名作答：同一问未知册名，未配置的渠道答 403，
// 配置了的渠道才答 400（ADR-0055 决定三）。
func TestTheChannelIsCheckedBeforeTheRegistry(t *testing.T) {
	const target = "/transport-fulfillment-records?registry=unknown"
	unconfigured := tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(
		tfhttp.UnconfiguredIntake{}, unreachableReviewCatalogue{t: t},
	)
	response := serveGet(unconfigured, target)
	if response.Code != http.StatusForbidden || problemCode(t, response) != "ACCESS_CHANNEL_NOT_CONFIGURED" {
		t.Fatalf("未配置的渠道：status = %d body = %s", response.Code, response.Body.String())
	}

	configured := tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(
		grantedIntake(), unreachableReviewCatalogue{t: t},
	)
	response = serveGet(configured, target)
	if response.Code != http.StatusBadRequest || problemCode(t, response) != "MALFORMED_REQUEST" {
		t.Fatalf("配置了的渠道：status = %d body = %s", response.Code, response.Body.String())
	}
}

// Covers: ADR-0022 — Intake 的三格各自映射：坏请求 400、未配置 403（上面单独用例）、
// 其余是 500 INTAKE_FAILED。
func TestTransportFulfillmentRecordsIntakeFailuresKeepTheirGrades(t *testing.T) {
	malformed := tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(
		failingCatalogueIntake{err: fmt.Errorf("%w: no scope", tfhttp.ErrMalformedRequest)},
		unreachableReviewCatalogue{t: t},
	)
	response := serveGet(malformed, fulfillmentTarget)
	if response.Code != http.StatusBadRequest || problemCode(t, response) != "MALFORMED_REQUEST" {
		t.Fatalf("malformed: %d %s", response.Code, response.Body.String())
	}
	assertNoOutcome(t, response)

	failing := tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(
		failingCatalogueIntake{err: errors.New("identity capability is down")},
		unreachableReviewCatalogue{t: t},
	)
	response = serveGet(failing, fulfillmentTarget)
	if response.Code != http.StatusInternalServerError || problemCode(t, response) != "INTAKE_FAILED" {
		t.Fatalf("failing: %d %s", response.Code, response.Body.String())
	}
	assertNoOutcome(t, response)
}

// Covers: ADR-0022 — 读库失败没有形成答案：500 + NO_ANSWER_FORMED，不带业务结果格。
func TestTransportFulfillmentRecordsQueryAnswers500WhenTheRegisterFails(t *testing.T) {
	for _, registry := range fulfillmentRegistries {
		t.Run(registry, func(t *testing.T) {
			register := &stubReviewCatalogue{err: errors.New("database is down")}
			response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry="+registry)

			if response.Code != http.StatusInternalServerError || problemCode(t, response) != "NO_ANSWER_FORMED" {
				t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
			}
			assertNoOutcome(t, response)
		})
	}
}

// Covers: 逐格转写 — 班次册：身份、版本、方向三格、出发与到达、服务范围与来历照转写；临时班次不带出处三键；没有
// 执行准备与实际执行键（无处可登不代填）；读口收到的是接入面裁决的键。查询串上自报的 tenant 是集外键、准入之后答 400，
// 见 TestRecordsCatalogueRefusesSelfReportedTenantAndLimit。
func TestTransportScheduleRegistryTranscribesRows(t *testing.T) {
	register := &stubReviewCatalogue{
		schedules: []ports.TransportScheduleCatalogueRow{
			{
				ScheduleID:   "sched-1",
				Version:      2,
				Connection:   "SYN-CONN-1",
				FromNode:     "SYN-NODE-A",
				ToNode:       "SYN-NODE-B",
				DepartsAt:    catalogueBaseAt,
				ArrivesAt:    catalogueBaseAt.Add(6 * time.Hour),
				ServiceScope: "SYN-SCOPE-01",
				Origin:       "AD_HOC",
				RecordedAt:   catalogueBaseAt.Add(time.Minute),
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=transport-schedule")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if register.gotTenant != "TENANT-1" || register.gotLimit != 25 {
		t.Fatalf("读口收到的键走样：tenant=%q limit=%d", register.gotTenant, register.gotLimit)
	}
	var body struct {
		Outcome   string                       `json:"outcome"`
		Schedules []map[string]json.RawMessage `json:"schedules"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "TRANSPORT_SCHEDULES_LISTED" || len(body.Schedules) != 1 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	schedule := body.Schedules[0]
	if string(schedule["scheduleId"]) != `"sched-1"` ||
		string(schedule["version"]) != `2` ||
		string(schedule["connection"]) != `"SYN-CONN-1"` ||
		string(schedule["fromNode"]) != `"SYN-NODE-A"` ||
		string(schedule["toNode"]) != `"SYN-NODE-B"` ||
		string(schedule["departsAt"]) != `"`+catalogueBaseAt.Format(time.RFC3339Nano)+`"` ||
		string(schedule["arrivesAt"]) != `"`+catalogueBaseAt.Add(6*time.Hour).Format(time.RFC3339Nano)+`"` ||
		string(schedule["serviceScope"]) != `"SYN-SCOPE-01"` ||
		string(schedule["origin"]) != `"AD_HOC"` {
		t.Fatalf("班次行转写走样：%s", response.Body.String())
	}
	for _, key := range []string{"preparation", "actualExecution", "direction", "template", "templateVersion", "runningDate"} {
		if _, present := schedule[key]; present {
			t.Fatalf("班次行不该带 %q 键（无处可登不代填）：%s", key, response.Body.String())
		}
	}
}

// Covers: 逐格转写 — 周期安排册（ADR-0201）：正文照转写，出发时刻写当地 HH:MM，生效区间不设终点时不带终点键；
// 没有任何绝对出发时刻键——周期安排不是班次。
func TestScheduleTemplateRegistryTranscribesRows(t *testing.T) {
	register := &stubReviewCatalogue{
		templates: []ports.ScheduleTemplateCatalogueRow{
			{
				Template:             "SYN-TPL-1",
				Version:              3,
				Connection:           "SYN-CONN-1",
				FromNode:             "SYN-NODE-A",
				ToNode:               "SYN-NODE-B",
				Weekdays:             []string{"MON", "WED"},
				DepartureLocalMinute: 22*60 + 5,
				DurationMinutes:      600,
				TimeZone:             "Asia/Shanghai",
				ServiceScope:         "SYN-SCOPE-01",
				EffectiveFrom:        "2026-01-01",
				Capacities: []ports.ScheduleTemplateCapacityRow{
					{Dimension: "WEIGHT", Unit: "KG", Capacity: 9007199254740993},
					{Dimension: "PIECES", Unit: "PCS", Capacity: 800},
				},
				RecordedAt: catalogueBaseAt,
			},
			{
				Template:             "SYN-TPL-2",
				Version:              1,
				Connection:           "SYN-CONN-2",
				FromNode:             "SYN-NODE-B",
				ToNode:               "SYN-NODE-C",
				Weekdays:             []string{"SUN"},
				DepartureLocalMinute: 60,
				DurationMinutes:      90,
				TimeZone:             "Asia/Singapore",
				ServiceScope:         "SYN-SCOPE-01",
				EffectiveFrom:        "2026-01-01",
				RecordedAt:           catalogueBaseAt,
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=transport-schedule-template")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Outcome   string                       `json:"outcome"`
		Templates []map[string]json.RawMessage `json:"templates"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "SCHEDULE_TEMPLATES_LISTED" || len(body.Templates) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	template := body.Templates[0]
	if string(template["template"]) != `"SYN-TPL-1"` ||
		string(template["version"]) != `3` ||
		string(template["weekdays"]) != `["MON","WED"]` ||
		string(template["departureLocalTime"]) != `"22:05"` ||
		string(template["durationMinutes"]) != `600` ||
		string(template["timeZone"]) != `"Asia/Shanghai"` ||
		string(template["effectiveFrom"]) != `"2026-01-01"` ||
		string(template["capacities"]) != `[{"dimension":"WEIGHT","unit":"KG","capacity":"9007199254740993"},{"dimension":"PIECES","unit":"PCS","capacity":"800"}]` {
		t.Fatalf("周期安排行转写走样：%s", response.Body.String())
	}
	// 不声明容量的周期安排：capacities 照样在场，是空数组——「没声明」与「键丢了」分得开。
	if string(body.Templates[1]["capacities"]) != `[]` {
		t.Fatalf("不声明容量的周期安排应答空数组：%s", response.Body.String())
	}
	for _, key := range []string{"effectiveUntil", "departsAt", "arrivesAt"} {
		if _, present := template[key]; present {
			t.Fatalf("周期安排行不该带 %q 键：%s", key, response.Body.String())
		}
	}
	if empty := serveGet(recordsEndpoint(&stubReviewCatalogue{}), "/transport-fulfillment-records?registry=transport-schedule-template"); arrayAt(t, empty, "templates") != "[]" {
		t.Fatalf("空周期安排册应答空数组：%s", empty.Body.String())
	}
}

// Covers: 逐格转写 — 容量池册四量是十进制计数串（2^53 之上 JSON number 会被 JS 读者
// 悄悄取整），逐维独立不互相抵扣。
func TestCapacityPoolRegistryTranscribesQuantitiesAsStrings(t *testing.T) {
	register := &stubReviewCatalogue{
		pools: []ports.CapacityPoolCatalogueRow{
			{
				PoolID:     "sched-1/WEIGHT",
				Schedule:   "sched-1",
				Dimension:  "WEIGHT",
				Unit:       "kg",
				Capacity:   9007199254740993, // 2^53+1：直投 number 必失真
				Reserved:   15,
				Released:   2,
				Consumed:   3,
				RecordedAt: catalogueBaseAt,
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=capacity-pool")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Outcome string                       `json:"outcome"`
		Pools   []map[string]json.RawMessage `json:"pools"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "CAPACITY_POOLS_LISTED" || len(body.Pools) != 1 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	pool := body.Pools[0]
	if string(pool["poolId"]) != `"sched-1/WEIGHT"` ||
		string(pool["schedule"]) != `"sched-1"` ||
		string(pool["dimension"]) != `"WEIGHT"` ||
		string(pool["unit"]) != `"kg"` ||
		string(pool["capacity"]) != `"9007199254740993"` ||
		string(pool["reserved"]) != `"15"` ||
		string(pool["released"]) != `"2"` ||
		string(pool["consumed"]) != `"3"` {
		t.Fatalf("容量池行转写走样：%s", response.Body.String())
	}
}

// Covers: 逐格转写 — 权威交接册：三值裁决词原样透出；已交接行不带依据键；更正版本
// 带回指两键；两方参与方引用各占一键，不折成一个「边界」串。
func TestTransportHandoverRegistryTranscribesVersionChain(t *testing.T) {
	correctedAt := catalogueBaseAt.Add(2 * time.Hour)
	register := &stubReviewCatalogue{
		handovers: []ports.TransportHandoverCatalogueRow{
			{
				Object: "parcel-1", Scope: "scope-1", Version: "handover-v2",
				ReleasedBy: "node-1", ReceivedBy: "carrier-1",
				Verdict: "REFUSED", Basis: "seal-broken",
				CorrectsVersion: "handover-v1", CorrectedAt: &correctedAt,
				JudgedAt:   catalogueBaseAt.Add(time.Hour),
				RecordedAt: catalogueBaseAt.Add(time.Hour),
			},
			{
				Object: "parcel-1", Scope: "scope-1", Version: "handover-v1",
				ReleasedBy: "node-1", ReceivedBy: "carrier-1",
				Verdict:    "HANDED_OVER",
				JudgedAt:   catalogueBaseAt,
				RecordedAt: catalogueBaseAt,
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=transport-handover")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Outcome   string                       `json:"outcome"`
		Handovers []map[string]json.RawMessage `json:"handovers"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "TRANSPORT_HANDOVERS_LISTED" || len(body.Handovers) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	refused := body.Handovers[0]
	if string(refused["object"]) != `"parcel-1"` ||
		string(refused["scope"]) != `"scope-1"` ||
		string(refused["version"]) != `"handover-v2"` ||
		string(refused["releasedBy"]) != `"node-1"` ||
		string(refused["receivedBy"]) != `"carrier-1"` ||
		string(refused["verdict"]) != `"REFUSED"` ||
		string(refused["basis"]) != `"seal-broken"` ||
		string(refused["correctsVersion"]) != `"handover-v1"` ||
		string(refused["correctedAt"]) != `"`+correctedAt.Format(time.RFC3339Nano)+`"` {
		t.Fatalf("更正版转写走样：%s", response.Body.String())
	}
	handed := body.Handovers[1]
	if string(handed["verdict"]) != `"HANDED_OVER"` {
		t.Fatalf("首登版转写走样：%s", response.Body.String())
	}
	for _, key := range []string{"basis", "correctsVersion", "correctedAt"} {
		if _, present := handed[key]; present {
			t.Fatalf("已交接首登行不该带 %q 键：%s", key, response.Body.String())
		}
	}
}

// Covers: 逐格转写 — 有效交付册：证明是引用键不是证据内容；首登行不带更正两键；
// 更正版本带回指。
func TestEffectiveDeliveryRegistryTranscribesRows(t *testing.T) {
	correctedAt := catalogueBaseAt.Add(3 * time.Hour)
	register := &stubReviewCatalogue{
		deliveries: []ports.EffectiveDeliveryCatalogueRow{
			{
				Object: "parcel-1", Attempt: "attempt-1", Version: "delivery-v2",
				Place: "door-1", Method: "signature", Recipient: "recipient-1",
				Proof:           "pod-2",
				CorrectsVersion: "delivery-v1", CorrectedAt: &correctedAt,
				OccurredAt: catalogueBaseAt,
				RecordedAt: catalogueBaseAt.Add(time.Minute),
			},
			{
				Object: "parcel-2", Attempt: "attempt-2", Version: "delivery-v3",
				Place: "locker-1", Method: "locker", Recipient: "recipient-2",
				Proof:      "pod-3",
				OccurredAt: catalogueBaseAt.Add(-time.Hour),
				RecordedAt: catalogueBaseAt,
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=effective-delivery")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Outcome    string                       `json:"outcome"`
		Deliveries []map[string]json.RawMessage `json:"deliveries"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "EFFECTIVE_DELIVERIES_LISTED" || len(body.Deliveries) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	corrected := body.Deliveries[0]
	if string(corrected["object"]) != `"parcel-1"` ||
		string(corrected["attempt"]) != `"attempt-1"` ||
		string(corrected["version"]) != `"delivery-v2"` ||
		string(corrected["place"]) != `"door-1"` ||
		string(corrected["method"]) != `"signature"` ||
		string(corrected["recipient"]) != `"recipient-1"` ||
		string(corrected["proof"]) != `"pod-2"` ||
		string(corrected["correctsVersion"]) != `"delivery-v1"` ||
		string(corrected["correctedAt"]) != `"`+correctedAt.Format(time.RFC3339Nano)+`"` ||
		string(corrected["occurredAt"]) != `"`+catalogueBaseAt.Format(time.RFC3339Nano)+`"` {
		t.Fatalf("更正版转写走样：%s", response.Body.String())
	}
	first := body.Deliveries[1]
	for _, key := range []string{"correctsVersion", "correctedAt"} {
		if _, present := first[key]; present {
			t.Fatalf("首登行不该带 %q 键：%s", key, response.Body.String())
		}
	}
}

// Covers: 逐格转写 — 总单册（ADR-0113 决定六）：一行一版本；首版不带回指两键与替代者；
// 关联重述版仍 IN_FORCE 且回指前版；已替代版带 replacedBy；可缺引用缺席即不带键；关联数
// 是十进制计数串。
func TestCarrierMasterDocumentRegistryTranscribesVersionChain(t *testing.T) {
	changedAt := catalogueBaseAt.Add(2 * time.Hour)
	register := &stubReviewCatalogue{
		masterDocuments: []ports.CarrierMasterDocumentCatalogueRow{
			{
				Document: "SYN-MAWB-1", Version: "MDV-3", Issuer: "party/carrier-x", Scope: "SYN-LANE-1",
				Standing: "SUPERSEDED", Supersedes: "MDV-2", ReplacedBy: "SYN-MAWB-1B",
				AssociationCount: 2, ChangedAt: &changedAt,
				RecordedAt: catalogueBaseAt.Add(3 * time.Hour),
			},
			{
				Document: "SYN-MAWB-1", Version: "MDV-2", Issuer: "party/carrier-x", Scope: "SYN-LANE-1",
				Commission: "COMM-1", Booking: "BOOK-1",
				Standing: "IN_FORCE", Supersedes: "MDV-1",
				AssociationCount: 2, ChangedAt: &changedAt,
				RecordedAt: catalogueBaseAt.Add(2 * time.Hour),
			},
			{
				Document: "SYN-MAWB-1", Version: "MDV-1", Issuer: "party/carrier-x", Scope: "SYN-LANE-1",
				Standing: "IN_FORCE", AssociationCount: 0,
				RecordedAt: catalogueBaseAt,
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=carrier-master-document")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if register.gotTenant != "TENANT-1" || register.gotLimit != 25 {
		t.Fatalf("读口收到的键走样：tenant=%q limit=%d", register.gotTenant, register.gotLimit)
	}
	var body struct {
		Outcome         string                       `json:"outcome"`
		MasterDocuments []map[string]json.RawMessage `json:"masterDocuments"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "CARRIER_MASTER_DOCUMENTS_LISTED" || len(body.MasterDocuments) != 3 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	superseded := body.MasterDocuments[0]
	if string(superseded["document"]) != `"SYN-MAWB-1"` ||
		string(superseded["version"]) != `"MDV-3"` ||
		string(superseded["issuer"]) != `"party/carrier-x"` ||
		string(superseded["scope"]) != `"SYN-LANE-1"` ||
		string(superseded["standing"]) != `"SUPERSEDED"` ||
		string(superseded["supersedes"]) != `"MDV-2"` ||
		string(superseded["replacedBy"]) != `"SYN-MAWB-1B"` ||
		string(superseded["associationCount"]) != `"2"` ||
		string(superseded["changedAt"]) != `"`+changedAt.Format(time.RFC3339Nano)+`"` {
		t.Fatalf("已替代版转写走样：%s", response.Body.String())
	}
	for _, key := range []string{"commission", "booking"} {
		if _, present := superseded[key]; present {
			t.Fatalf("没登的可缺引用不该带 %q 键：%s", key, response.Body.String())
		}
	}
	restated := body.MasterDocuments[1]
	if string(restated["standing"]) != `"IN_FORCE"` ||
		string(restated["supersedes"]) != `"MDV-1"` ||
		string(restated["commission"]) != `"COMM-1"` ||
		string(restated["booking"]) != `"BOOK-1"` {
		t.Fatalf("关联重述版转写走样：%s", response.Body.String())
	}
	if _, present := restated["replacedBy"]; present {
		t.Fatalf("仍有效的版本不该带 replacedBy 键：%s", response.Body.String())
	}
	first := body.MasterDocuments[2]
	if string(first["associationCount"]) != `"0"` {
		t.Fatalf("零关联应转写成 \"0\"：%s", response.Body.String())
	}
	for _, key := range []string{"supersedes", "changedAt", "replacedBy"} {
		if _, present := first[key]; present {
			t.Fatalf("首版不该带 %q 键：%s", key, response.Body.String())
		}
	}
}

// Covers: ADR-0077 Decision 四 — 空登记册是内容不是错误：200 + 空数组（不是 null），
// 各本册子一致。写入方是各命令端点的真渠道，未配置时册子就是空的，读面不代答续办。
// 总单一格自 ADR-0113 立册起属这一族：空册说的是「登记册为空」，不是「无处可登」。
func TestEmptyFulfillmentRegistersAnswerEmptyArrays(t *testing.T) {
	for registry, key := range map[string]string{
		"transport-schedule":              "schedules",
		"capacity-pool":                   "pools",
		"transport-handover":              "handovers",
		"effective-delivery":              "deliveries",
		"carrier-master-document":         "masterDocuments",
		"transport-preparation":           "preparations",
		"delivery-dispatch-pending":       "pendings",
		"delivery-dispatch-reask-cadence": "cadences",
		"booking-request":                 "bookings",
		"booking-answer-bounce":           "bounces",
		"pending-attempt-result":          "results",
		"actual-fulfillment-segment":      "segments",
		"fulfillment-participation":       "participations",
		"actual-carrier-judgment":         "judgments",
		"segment-commission-adoption":     "adoptions",
		"segment-auto-closure-rule":       "rules",
		"open-delivery-task":              "tasks",
		"delivered-attempt":               "attempts",
	} {
		t.Run(registry, func(t *testing.T) {
			register := &stubReviewCatalogue{}
			response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry="+registry)

			if response.Code != http.StatusOK {
				t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
			}
			if raw := arrayAt(t, response, key); raw != "[]" {
				t.Fatalf("%s = %s, want []", key, raw)
			}
		})
	}
}

// Covers: ADR-0201 决定七——准备结果册逐格转写：段、对象、规则、结论、方向与窗口、需求量快照、选中的班次与逐候选依据
// 照写下的样子透出；可用量按十进制串；没选中的结论不带 selectedSchedule 键；换不成池单位的需求量不带 requested 键。
func TestTransportPreparationRegistryTranscribesRows(t *testing.T) {
	judgedAt := catalogueBaseAt.Add(time.Hour)
	register := &stubReviewCatalogue{
		preparations: []ports.TransportPreparationCatalogueRow{
			{
				PlannedLeg: "RPV-1#2", Object: "SYN-PARCEL-1", Rule: "TF-PREPARE/1", Outcome: "OPPORTUNITY_PREPARED",
				Connection: "SYN-CONN-1", FromNode: "SYN-NODE-A", ToNode: "SYN-NODE-B",
				WindowStart: catalogueBaseAt, WindowEnd: catalogueBaseAt.Add(6 * time.Hour),
				DemandSource: "declaration", DemandAnchor: "baseline",
				Demand:   []ports.PreparationDemandRow{{Dimension: "WEIGHT", Amount: "1.50", Unit: "KG"}},
				Selected: "SYN-TPL-1/2026-10-21",
				Candidates: []ports.PreparationCandidateRow{{
					Schedule: "SYN-TPL-1/2026-10-21", Version: 0,
					DepartsAt: catalogueBaseAt.Add(time.Hour), ArrivesAt: catalogueBaseAt.Add(3 * time.Hour),
					Verdict: "CAPACITY_SUFFICIENT",
					Pools: []ports.PreparationPoolRow{{
						Pool: "SYN-TPL-1/2026-10-21/WEIGHT", Dimension: "WEIGHT", Unit: "KG",
						Available: 5000, Requested: "1.5", Verdict: "SUFFICIENT",
					}},
				}},
				JudgedAt: judgedAt, RecordedAt: judgedAt,
			},
			{
				PlannedLeg: "RPV-1#3", Object: "SYN-PARCEL-1", Rule: "TF-PREPARE/1", Outcome: "CAPACITY_UNCONFIRMED",
				Connection: "SYN-CONN-2", FromNode: "SYN-NODE-B", ToNode: "SYN-NODE-C",
				WindowStart: catalogueBaseAt, WindowEnd: catalogueBaseAt.Add(time.Hour),
				DemandSource: "declaration",
				Demand:       []ports.PreparationDemandRow{},
				Candidates: []ports.PreparationCandidateRow{{
					Schedule: "SYN-ADHOC-1", Version: 1,
					DepartsAt: catalogueBaseAt, ArrivesAt: catalogueBaseAt.Add(time.Hour),
					Verdict: "CAPACITY_UNCONFIRMED",
					Pools: []ports.PreparationPoolRow{{
						Pool: "SYN-ADHOC-1/WEIGHT", Dimension: "WEIGHT", Unit: "kg", Available: 10, Verdict: "UNIT_NOT_CONVERTIBLE",
					}},
				}},
				JudgedAt: judgedAt, RecordedAt: judgedAt,
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=transport-preparation")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if register.gotTenant != "TENANT-1" || register.gotLimit != 25 {
		t.Fatalf("读口收到的键走样：tenant=%q limit=%d", register.gotTenant, register.gotLimit)
	}
	var body struct {
		Outcome      string                       `json:"outcome"`
		Preparations []map[string]json.RawMessage `json:"preparations"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "TRANSPORT_PREPARATIONS_LISTED" || len(body.Preparations) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	prepared := body.Preparations[0]
	if string(prepared["plannedLeg"]) != `"RPV-1#2"` ||
		string(prepared["object"]) != `"SYN-PARCEL-1"` ||
		string(prepared["rule"]) != `"TF-PREPARE/1"` ||
		string(prepared["outcome"]) != `"OPPORTUNITY_PREPARED"` ||
		string(prepared["connection"]) != `"SYN-CONN-1"` ||
		string(prepared["demandSource"]) != `"declaration"` ||
		string(prepared["demandAnchor"]) != `"baseline"` ||
		string(prepared["selectedSchedule"]) != `"SYN-TPL-1/2026-10-21"` ||
		string(prepared["demand"]) != `[{"dimension":"WEIGHT","amount":"1.50","unit":"KG"}]` ||
		string(prepared["candidates"]) != `[{"schedule":"SYN-TPL-1/2026-10-21","version":0,`+
			`"departsAt":"`+catalogueBaseAt.Add(time.Hour).Format(time.RFC3339Nano)+`",`+
			`"arrivesAt":"`+catalogueBaseAt.Add(3*time.Hour).Format(time.RFC3339Nano)+`",`+
			`"verdict":"CAPACITY_SUFFICIENT","pools":[{"pool":"SYN-TPL-1/2026-10-21/WEIGHT","dimension":"WEIGHT",`+
			`"unit":"KG","available":"5000","requested":"1.5","verdict":"SUFFICIENT"}]}]` {
		t.Fatalf("已准备一行转写走样：%s", response.Body.String())
	}
	unconfirmed := body.Preparations[1]
	for _, key := range []string{"selectedSchedule", "demandAnchor"} {
		if _, present := unconfirmed[key]; present {
			t.Fatalf("待确认一行不该带 %q 键：%s", key, response.Body.String())
		}
	}
	if string(unconfirmed["demand"]) != `[]` ||
		string(unconfirmed["candidates"]) != `[{"schedule":"SYN-ADHOC-1","version":1,`+
			`"departsAt":"`+catalogueBaseAt.Format(time.RFC3339Nano)+`",`+
			`"arrivesAt":"`+catalogueBaseAt.Add(time.Hour).Format(time.RFC3339Nano)+`",`+
			`"verdict":"CAPACITY_UNCONFIRMED","pools":[{"pool":"SYN-ADHOC-1/WEIGHT","dimension":"WEIGHT",`+
			`"unit":"kg","available":"10","verdict":"UNIT_NOT_CONVERTIBLE"}]}]` {
		t.Fatalf("待确认一行转写走样：%s", response.Body.String())
	}
}

// Covers: `AT-TF-362`（传输面）——票 docs-consistency/code/90 要裁的「待确认复核清单」——还在待确认的逐对象尝试结果一册：两侧合并，逐格转写待确认那一版的来源与
// 缺口，揽收一侧带更正口要指名的 sourceId、派送一侧不带；读口收到的是接入面裁决的租户与上限。
func TestPendingAttemptResultRegistryTranscribesBothSides(t *testing.T) {
	register := &stubReviewCatalogue{pendingResults: []ports.PendingAttemptResultRow{
		{
			Side: ports.PendingAttemptSidePickup, SourceID: "SYN-DEVICE-01/attempt-90", Attempt: "SYN-ATTEMPT-90", Object: "SYN-PARCEL-90-01",
			Task: "SYN-TASK-90", ExecutedBy: "SYN-COURIER-90", Place: "SYN-PLACE-90", Source: "SYN-SOURCE/vehicle-arrival",
			Gap: "SYN-GAP/no-receipt", OccurredAt: time.Date(2026, 9, 24, 0, 45, 0, 0, time.UTC),
		},
		{
			Side: ports.PendingAttemptSideDelivery, Attempt: "SYN-DELIVERY-ATTEMPT-90", Object: "SYN-PARCEL-90-02",
			Task: "SYN-DISPATCH-90", ExecutedBy: "SYN-COURIER-91", Place: "SYN-PLACE-91", Source: "SYN-SOURCE/signature-scan",
			Gap: "SYN-CONFLICT/signature-vs-address", OccurredAt: time.Date(2026, 9, 25, 2, 5, 0, 0, time.UTC),
		},
	}}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=pending-attempt-result")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var answer struct {
		Outcome string           `json:"outcome"`
		Results []map[string]any `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if answer.Outcome != "PENDING_ATTEMPT_RESULTS_LISTED" || len(answer.Results) != 2 {
		t.Fatalf("answer = %s", response.Body.String())
	}
	pickup, delivery := answer.Results[0], answer.Results[1]
	if pickup["side"] != "PICKUP" || pickup["sourceId"] != "SYN-DEVICE-01/attempt-90" || pickup["attempt"] != "SYN-ATTEMPT-90" ||
		pickup["object"] != "SYN-PARCEL-90-01" || pickup["source"] != "SYN-SOURCE/vehicle-arrival" || pickup["gap"] != "SYN-GAP/no-receipt" ||
		pickup["occurredAt"] != "2026-09-24T00:45:00Z" {
		t.Fatalf("pickup row = %v", pickup)
	}
	if _, present := delivery["sourceId"]; present || delivery["side"] != "DELIVERY" || delivery["gap"] != "SYN-CONFLICT/signature-vs-address" {
		t.Fatalf("delivery row = %v", delivery)
	}
	if register.gotTenant == "" || register.gotLimit == 0 {
		t.Fatalf("the register was asked tenant %q limit %d", register.gotTenant, register.gotLimit)
	}
}

// Covers: 手工登记两张表单的挑选册——开着的末端派送任务逐格转写工作范围与货，有妥投的派送尝试逐格转写尝试与逐件结果；读口收到的是
// 接入面裁决的租户。
func TestManualEntryPickerRegistriesTranscribeTheirRows(t *testing.T) {
	at := time.Date(2026, 12, 9, 2, 0, 0, 0, time.UTC)
	register := &stubReviewCatalogue{
		openTasks: []ports.OpenDeliveryTaskRow{{
			Task: "SYN-TASK-1", Place: "DPR-1:SYN-TENANT-01/REQ-1/DELIVERY_PLACE/baseline", WindowFrom: at, WindowTo: at.Add(4 * time.Hour),
			Conditions: "CLO-0123456789abcdef", OpenedAt: at.Add(-time.Hour), Objects: []string{"SYN-PARCEL-1", "SYN-PARCEL-2"},
		}},
		delivered: []ports.DeliveredAttemptRow{{
			Attempt: "SYN-ATT-1", Task: "SYN-TASK-1", ExecutedBy: "SYN-COURIER-1", Place: "SYN-PLACE-1", PlannedFrom: at, ArrivedAt: at.Add(time.Hour),
			Results: []ports.DeliveredAttemptObjectResult{{Object: "SYN-PARCEL-1", Outcome: "DELIVERED"}, {Object: "SYN-PARCEL-2", Outcome: "REFUSED"}},
		}},
	}
	tasks := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=open-delivery-task")
	if tasks.Code != http.StatusOK || register.gotTenant == "" {
		t.Fatalf("status = %d tenant = %q body = %s", tasks.Code, register.gotTenant, tasks.Body.String())
	}
	if raw := arrayAt(t, tasks, "tasks"); raw != `[{"task":"SYN-TASK-1","place":"DPR-1:SYN-TENANT-01/REQ-1/DELIVERY_PLACE/baseline",`+
		`"windowFrom":"2026-12-09T02:00:00Z","windowTo":"2026-12-09T06:00:00Z","conditions":"CLO-0123456789abcdef",`+
		`"openedAt":"2026-12-09T01:00:00Z","objects":["SYN-PARCEL-1","SYN-PARCEL-2"]}]` {
		t.Fatalf("任务一行转写走样：%s", raw)
	}
	attempts := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=delivered-attempt")
	if attempts.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", attempts.Code, attempts.Body.String())
	}
	if raw := arrayAt(t, attempts, "attempts"); raw != `[{"attempt":"SYN-ATT-1","task":"SYN-TASK-1","executedBy":"SYN-COURIER-1",`+
		`"place":"SYN-PLACE-1","plannedFrom":"2026-12-09T02:00:00Z","arrivedAt":"2026-12-09T03:00:00Z",`+
		`"results":[{"object":"SYN-PARCEL-1","outcome":"DELIVERED"},{"object":"SYN-PARCEL-2","outcome":"REFUSED"}]}]` {
		t.Fatalf("尝试一行转写走样：%s", raw)
	}
}
