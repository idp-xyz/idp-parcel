package networkhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	networkhttp "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

var endpointBaseAt = time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)

// grantedCatalogueIntake 装出「认证已就位」的接入面：作用域与页大小都来自它，不读
// 请求内容。真渠道（操作者渠道，ADR-0100）未就位，生产装配点不会有这样的实现——它只在测试里
// 存在，为的是隔离验证端点的分派与转写。
type grantedCatalogueIntake struct {
	tenant string
	limit  int
}

func (intake grantedCatalogueIntake) IntakeCatalogueQuery(
	_ context.Context, _ *http.Request,
) (networkhttp.NetworkCatalogQuery, error) {
	reference, err := domain.NewOperationsScopeReference("OPS-SCOPE-1")
	if err != nil {
		return networkhttp.NetworkCatalogQuery{}, err
	}
	tenant, err := domain.NewTenantID(intake.tenant)
	if err != nil {
		return networkhttp.NetworkCatalogQuery{}, err
	}
	scope, err := domain.NewOperationsQueryScope(reference, tenant, customerscope.All())
	if err != nil {
		return networkhttp.NetworkCatalogQuery{}, err
	}
	return networkhttp.NetworkCatalogQuery{Scope: scope, Limit: intake.limit}, nil
}

type failingCatalogueIntake struct{ err error }

func (intake failingCatalogueIntake) IntakeCatalogueQuery(
	_ context.Context, _ *http.Request,
) (networkhttp.NetworkCatalogQuery, error) {
	return networkhttp.NetworkCatalogQuery{}, intake.err
}

// stubCatalogReader 是读口替身：记录收到的键与查询对象，交回预置的行、page 两格或故障。
type stubCatalogReader struct {
	nodes       []ports.NodeDefinitionVersion
	connections []ports.ConnectionDefinitionVersion
	lines       []ports.LineDefinitionVersion
	areas       []ports.ServiceAreaDefinitionVersion
	calendars   []ports.ServiceCalendarDefinitionVersion
	adjustments []ports.AvailabilityAdjustmentStatement
	strategies  []ports.RouteStrategyDefinitionVersion
	legs        map[ports.LineVersionKey]ports.LineLegs
	legsErr     error
	next        func(cataloguepage.Query) string
	total       int64
	err         error

	gotTenant string
	gotLimit  int
	gotQuery  cataloguepage.Query
}

func pageOf[Row any](stub *stubCatalogReader, tenant domain.TenantID, limit int, query cataloguepage.Query, rows []Row) (cataloguepage.Result[Row], error) {
	stub.gotTenant, stub.gotLimit, stub.gotQuery = tenant.String(), limit, query
	page := cataloguepage.Result[Row]{Rows: rows, Total: stub.total}
	if stub.next != nil {
		page.Next = stub.next(query)
	}
	return page, stub.err
}

func (stub *stubCatalogReader) ListNodeVersions(_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.NodeDefinitionVersion], error) {
	return pageOf(stub, tenant, limit, query, stub.nodes)
}

func (stub *stubCatalogReader) ListConnectionVersions(_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ConnectionDefinitionVersion], error) {
	return pageOf(stub, tenant, limit, query, stub.connections)
}

func (stub *stubCatalogReader) ListLineVersions(_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.LineDefinitionVersion], error) {
	return pageOf(stub, tenant, limit, query, stub.lines)
}

func (stub *stubCatalogReader) ListServiceAreaVersions(_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ServiceAreaDefinitionVersion], error) {
	return pageOf(stub, tenant, limit, query, stub.areas)
}

func (stub *stubCatalogReader) ListServiceCalendarVersions(_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ServiceCalendarDefinitionVersion], error) {
	return pageOf(stub, tenant, limit, query, stub.calendars)
}

func (stub *stubCatalogReader) ListAvailabilityAdjustments(_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.AvailabilityAdjustmentStatement], error) {
	return pageOf(stub, tenant, limit, query, stub.adjustments)
}

func (stub *stubCatalogReader) ListRouteStrategyVersions(_ context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.RouteStrategyDefinitionVersion], error) {
	return pageOf(stub, tenant, limit, query, stub.strategies)
}

func (stub *stubCatalogReader) LoadLineLegs(_ context.Context, _ domain.TenantID, keys []ports.LineVersionKey) (map[ports.LineVersionKey]ports.LineLegs, error) {
	legs := make(map[ports.LineVersionKey]ports.LineLegs, len(keys))
	for _, key := range keys {
		legs[key] = stub.legs[key]
	}
	return legs, stub.legsErr
}

// unreachableCatalogReader 断言读口未被触到：传输形状的拒绝与未配置格都发生在读库
// 之前。
type unreachableCatalogReader struct{ t *testing.T }

func (stub unreachableCatalogReader) fail() {
	stub.t.Fatal("a refused request reached the catalogue reader")
}

func (stub unreachableCatalogReader) ListNodeVersions(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.NodeDefinitionVersion], error) {
	stub.fail()
	return cataloguepage.Result[ports.NodeDefinitionVersion]{}, nil
}

func (stub unreachableCatalogReader) ListConnectionVersions(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.ConnectionDefinitionVersion], error) {
	stub.fail()
	return cataloguepage.Result[ports.ConnectionDefinitionVersion]{}, nil
}

func (stub unreachableCatalogReader) ListLineVersions(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.LineDefinitionVersion], error) {
	stub.fail()
	return cataloguepage.Result[ports.LineDefinitionVersion]{}, nil
}

func (stub unreachableCatalogReader) ListServiceAreaVersions(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.ServiceAreaDefinitionVersion], error) {
	stub.fail()
	return cataloguepage.Result[ports.ServiceAreaDefinitionVersion]{}, nil
}

func (stub unreachableCatalogReader) ListServiceCalendarVersions(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.ServiceCalendarDefinitionVersion], error) {
	stub.fail()
	return cataloguepage.Result[ports.ServiceCalendarDefinitionVersion]{}, nil
}

func (stub unreachableCatalogReader) ListAvailabilityAdjustments(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.AvailabilityAdjustmentStatement], error) {
	stub.fail()
	return cataloguepage.Result[ports.AvailabilityAdjustmentStatement]{}, nil
}

func (stub unreachableCatalogReader) ListRouteStrategyVersions(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.RouteStrategyDefinitionVersion], error) {
	stub.fail()
	return cataloguepage.Result[ports.RouteStrategyDefinitionVersion]{}, nil
}

func (stub unreachableCatalogReader) LoadLineLegs(context.Context, domain.TenantID, []ports.LineVersionKey) (map[ports.LineVersionKey]ports.LineLegs, error) {
	stub.fail()
	return nil, nil
}

func catalogRequest(t *testing.T, query string) *http.Request {
	t.Helper()
	return httptest.NewRequest(http.MethodGet, "/network-catalog"+query, nil)
}

func problemCode(t *testing.T, response *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode problem response %s: %v", response.Body.Bytes(), err)
	}
	return body.Error.Code
}

func assertNoOutcome(t *testing.T, response *httptest.ResponseRecorder) {
	t.Helper()
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &fields); err != nil {
		t.Fatalf("decode response %s: %v", response.Body.Bytes(), err)
	}
	if _, present := fields["outcome"]; present {
		t.Fatalf("a response that formed no answer carried an outcome: %s", response.Body.Bytes())
	}
}

var allFamilies = []string{
	"node", "connection", "line", "service-area",
	"service-calendar", "availability-adjustment", "route-strategy",
}

// Covers: ADR-0022 — 方法不对不是业务答案：405 + Allow，读口不被触到。
func TestNetworkCatalogQueryRefusesNonGetMethods(t *testing.T) {
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 50},
		unreachableCatalogReader{t: t},
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/network-catalog?family=node", nil))

	if response.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusMethodNotAllowed)
	}
	if allow := response.Header().Get("Allow"); allow != http.MethodGet {
		t.Fatalf("Allow = %q, want GET", allow)
	}
}

// Covers: family 封闭七族 — 缺席与未知值都是坏请求（替调用方默认一族就是替它猜）：配置了的渠道上答 400，读口不被
// 触到；family 在 Intake 之后才读，渠道未配置时这几问与写对的一问同答 403（ADR-0055 决定三，七族名公开也不例外）。
func TestNetworkCatalogQueryRejectsAnAbsentOrUnknownFamily(t *testing.T) {
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "SYN-TENANT-1", limit: 25},
		unreachableCatalogReader{t: t},
	)
	for name, query := range map[string]string{
		"absent":  "",
		"blank":   "?family=",
		"unknown": "?family=network-definition",
	} {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, catalogRequest(t, query))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("%s: status = %d, want %d", name, response.Code, http.StatusBadRequest)
		}
		if got := problemCode(t, response); got != "MALFORMED_REQUEST" {
			t.Fatalf("%s: code = %q, want MALFORMED_REQUEST", name, got)
		}
		assertUnconfiguredCatalogueRefusal(t, query)
	}
}

// Covers: ADR-0055/ADR-0077 Decision 三 — 未配置 Intake 对全部七族同答 403，分支选择
// 不泄露任何东西；读口不被触到。
func TestUnconfiguredCatalogueIntakeRefusesAllFamiliesIdentically(t *testing.T) {
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		networkhttp.UnconfiguredIntake{}, unreachableCatalogReader{t: t},
	)
	var baseline string
	for _, family := range allFamilies {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, catalogRequest(t, "?family="+family))
		if response.Code != http.StatusForbidden {
			t.Fatalf("%s: status = %d, want %d", family, response.Code, http.StatusForbidden)
		}
		if got := problemCode(t, response); got != "ACCESS_CHANNEL_NOT_CONFIGURED" {
			t.Fatalf("%s: code = %q, want ACCESS_CHANNEL_NOT_CONFIGURED", family, got)
		}
		assertNoOutcome(t, response)
		if baseline == "" {
			baseline = response.Body.String()
		} else if response.Body.String() != baseline {
			t.Fatalf("%s: 未配置答复与其他族不一致：%s vs %s", family, response.Body.String(), baseline)
		}
	}
}

// Covers: ADR-0022 — Intake 的三格各自映射：坏请求 400、未配置 403（上一用例）、
// 其余是 500 INTAKE_FAILED。
func TestCatalogueIntakeFailuresKeepTheirGrades(t *testing.T) {
	malformed := networkhttp.NewQueryNetworkCatalogEndpoint(
		failingCatalogueIntake{err: fmt.Errorf("%w: no scope", networkhttp.ErrMalformedRequest)},
		unreachableCatalogReader{t: t},
	)
	response := httptest.NewRecorder()
	malformed.ServeHTTP(response, catalogRequest(t, "?family=node"))
	if response.Code != http.StatusBadRequest || problemCode(t, response) != "MALFORMED_REQUEST" {
		t.Fatalf("malformed: %d %s", response.Code, response.Body.String())
	}

	failing := networkhttp.NewQueryNetworkCatalogEndpoint(
		failingCatalogueIntake{err: errors.New("identity capability is down")},
		unreachableCatalogReader{t: t},
	)
	response = httptest.NewRecorder()
	failing.ServeHTTP(response, catalogRequest(t, "?family=node"))
	if response.Code != http.StatusInternalServerError || problemCode(t, response) != "INTAKE_FAILED" {
		t.Fatalf("intake failure: %d %s", response.Code, response.Body.String())
	}
}

// Covers: ADR-0077 Decision 一/五 — 节点族逐字段转写：未闭版 effectiveTo 缺席、已闭版
// 在场；租户与页大小从作用域来（自报的 tenant / limit 在 ADR-0144 之下已是集外键，见
// TestSelfReportedScopeParametersAreRefused）。
func TestNodeVersionsAreListedVerbatim(t *testing.T) {
	reader := &stubCatalogReader{
		nodes: []ports.NodeDefinitionVersion{
			{
				Code: "node-hub", Version: 2, BusinessTimezone: "Europe/Berlin",
				EffectiveFrom: endpointBaseAt,
			},
			{
				Code: "node-hub", Version: 1, BusinessTimezone: "Asia/Shanghai",
				EffectiveFrom: endpointBaseAt.Add(-48 * time.Hour),
				EffectiveTo:   endpointBaseAt, HasEffectiveTo: true,
			},
		},
	}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader,
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=node"))

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if reader.gotTenant != "TENANT-1" || reader.gotLimit != 25 {
		t.Fatalf("读口收到的键走样：tenant=%q limit=%d（应取自作用域）",
			reader.gotTenant, reader.gotLimit)
	}

	var body struct {
		Outcome  string `json:"outcome"`
		Versions []struct {
			Code             string `json:"code"`
			Version          int32  `json:"version"`
			BusinessTimezone string `json:"businessTimezone"`
			EffectiveFrom    string `json:"effectiveFrom"`
			EffectiveTo      string `json:"effectiveTo"`
		} `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "NODE_VERSIONS_LISTED" || len(body.Versions) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	open, closed := body.Versions[0], body.Versions[1]
	if open.Version != 2 || open.BusinessTimezone != "Europe/Berlin" || open.EffectiveTo != "" {
		t.Fatalf("未闭版转写走样（终点该缺席）：%+v", open)
	}
	if closed.Version != 1 || closed.EffectiveTo != endpointBaseAt.Format(time.RFC3339Nano) {
		t.Fatalf("已闭版转写走样：%+v", closed)
	}
}

// Covers: AT-NR-111（读口半边）、AT-NR-112（读口半边）——登了名称的版本行带 displayName，没登的（含迁移之前登下的）
// 行上没有这个键，不答空串、不拿 code 顶；其余各键与没有名称这一格之前逐字节相同。
func TestNodeVersionsCarryTheirDisplayNameOnlyWhenRegistered(t *testing.T) {
	named, err := domain.NewNodeDisplayName("上海枢纽")
	if err != nil {
		t.Fatal(err)
	}
	reader := &stubCatalogReader{
		nodes: []ports.NodeDefinitionVersion{
			{Code: "node-hub", Version: 1, BusinessTimezone: "Asia/Shanghai", EffectiveFrom: endpointBaseAt},
			{Code: "node-hub", Version: 2, BusinessTimezone: "Asia/Shanghai", EffectiveFrom: endpointBaseAt, DisplayName: named},
		},
	}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader,
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=node"))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}

	var body struct {
		Versions []map[string]any `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if len(body.Versions) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	unnamed, withName := body.Versions[0], body.Versions[1]
	if _, present := unnamed["displayName"]; present {
		t.Fatalf("没登名称的版本行不该带 displayName：%v", unnamed)
	}
	wantKeys := []string{"businessTimezone", "code", "effectiveFrom", "version"}
	if keys := sortedKeys(unnamed); strings.Join(keys, ",") != strings.Join(wantKeys, ",") {
		t.Fatalf("没登名称的版本行键集 = %v，想要 %v", keys, wantKeys)
	}
	if withName["displayName"] != "上海枢纽" || withName["code"] != "node-hub" {
		t.Fatalf("登了名称的版本行走样：%v", withName)
	}
}

func sortedKeys(object map[string]any) []string {
	keys := make([]string, 0, len(object))
	for key := range object {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// Covers: 线路段链按序转写；调整族的封闭枚举词与解除时间逐字段透出（未解除缺席）。
func TestLineSegmentsAndAdjustmentChainsAreTransliteratedVerbatim(t *testing.T) {
	reader := &stubCatalogReader{
		lines: []ports.LineDefinitionVersion{{
			Code: "line-eu", Version: 1, Segments: []string{"conn-a-b", "conn-b-c"},
			BusinessTimezone: "Asia/Shanghai", ApplicableScopes: []string{"scope-declared"},
			EffectiveFrom: endpointBaseAt,
		}},
		adjustments: []ports.AvailabilityAdjustmentStatement{
			{
				Code: "adj-1", Version: 2, TargetKind: ports.TargetLine, TargetCode: "line-eu",
				Kind: ports.AdjustmentSuspension, Source: "NET-OPS/EVT-7",
				EffectiveAt: endpointBaseAt,
				LiftedAt:    endpointBaseAt.Add(time.Hour), HasLiftedAt: true,
			},
			{
				Code: "adj-1", Version: 1, TargetKind: ports.TargetLine, TargetCode: "line-eu",
				Kind: ports.AdjustmentSuspension, Source: "NET-OPS/EVT-7",
				EffectiveAt: endpointBaseAt,
			},
		},
	}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader,
	)

	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=line"))
	var lineBody struct {
		Outcome  string `json:"outcome"`
		Versions []struct {
			Segments         []string `json:"segments"`
			ApplicableScopes []string `json:"applicableScopes"`
		} `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &lineBody); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if lineBody.Outcome != "LINE_VERSIONS_LISTED" || len(lineBody.Versions) != 1 ||
		len(lineBody.Versions[0].Segments) != 2 || lineBody.Versions[0].Segments[0] != "conn-a-b" ||
		!slices.Equal(lineBody.Versions[0].ApplicableScopes, []string{"scope-declared"}) {
		t.Fatalf("线路转写走样：%s", response.Body.String())
	}

	response = httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=availability-adjustment"))
	var adjustmentBody struct {
		Outcome  string `json:"outcome"`
		Versions []struct {
			TargetKind string `json:"targetKind"`
			Kind       string `json:"kind"`
			Source     string `json:"source"`
			LiftedAt   string `json:"liftedAt"`
		} `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &adjustmentBody); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if adjustmentBody.Outcome != "AVAILABILITY_ADJUSTMENTS_LISTED" || len(adjustmentBody.Versions) != 2 {
		t.Fatalf("调整转写走样：%s", response.Body.String())
	}
	lifted, standing := adjustmentBody.Versions[0], adjustmentBody.Versions[1]
	if lifted.TargetKind != "LINE" || lifted.Kind != "SUSPENSION" || lifted.LiftedAt == "" {
		t.Fatalf("已解除陈述转写走样：%+v", lifted)
	}
	if standing.LiftedAt != "" {
		t.Fatalf("未解除陈述不该带解除时间：%+v", standing)
	}
}

// Covers: 服务日历逐格透出内容：登了的照出（登 0 出 0），没登的格缺席，派送出车时刻同一约定。
func TestServiceCalendarContentIsTransliteratedCellByCell(t *testing.T) {
	zero, delivery, departure := 0, 540, 540
	reader := &stubCatalogReader{calendars: []ports.ServiceCalendarDefinitionVersion{{
		TargetKind: ports.TargetNode, TargetCode: "node-lm", Version: 2, EffectiveFrom: endpointBaseAt,
		CutoffLocalMinute: &zero, DeliveryMinutes: &delivery, DeliveryDepartureLocalMinute: &departure,
	}}}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader,
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=service-calendar"))
	var body struct {
		Versions []map[string]json.RawMessage `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || len(body.Versions) != 1 {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	row := body.Versions[0]
	for key, want := range map[string]string{"cutoffLocalMinute": "0", "deliveryMinutes": "540", "deliveryDepartureLocalMinute": "540"} {
		if string(row[key]) != want {
			t.Fatalf("%s = %s，想要 %s；全文 %s", key, row[key], want, response.Body.String())
		}
	}
	for _, absent := range []string{"processingMinutes", "bufferMinutes"} {
		if _, present := row[absent]; present {
			t.Fatalf("没登的 %s 不该出现：%s", absent, response.Body.String())
		}
	}
}

// Covers: ADR-0077 Decision 四 — 空族是 2xx 成格 + 空数组（不是 null）：空族的续办
// 是去登记口登记，不是配置渠道，两格不得合并。
func TestAnEmptyFamilyAnswersAnEmptyArray(t *testing.T) {
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, &stubCatalogReader{},
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=service-area"))

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &fields); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if string(fields["outcome"]) != `"SERVICE_AREA_VERSIONS_LISTED"` {
		t.Fatalf("outcome 走样：%s", response.Body.String())
	}
	if string(fields["versions"]) != "[]" {
		t.Fatalf("空族没有交回空数组：%s", response.Body.String())
	}
	// ADR-0144 决定五：空目录仍如实答空——next 为 null、total 为 0，size 回显作用域给的页大小。
	if string(fields["page"]) != `{"size":25,"next":null,"total":0}` {
		t.Fatalf("空族的 page 走样：%s", response.Body.String())
	}
}

// Covers: ADR-0146 决定二的查阅半边——路由策略版本声明的排序形态随行透出；没声明的版本缺这
// 一格而不是给个空串，读的人分得出「选了哪一种」与「还没选」。比较币种同此办。
func TestRouteStrategyVersionsShowTheirDeclaredRankingForm(t *testing.T) {
	effective := time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)
	threshold := 500
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25},
		&stubCatalogReader{strategies: []ports.RouteStrategyDefinitionVersion{
			{Code: "strategy-declared", Version: 1, ApplicableScopes: []string{"scope-1"},
				RankingForm: domain.CostSingleDimensionRanking, HasComparisonCurrency: true, ComparisonCurrency: "CNY",
				AutoRerouteForm: domain.CostImprovementAutoReroute, AutoRerouteImprovementThresholdMinor: &threshold,
				EffectiveFrom: effective},
			{Code: "strategy-undeclared", Version: 1, ApplicableScopes: []string{"scope-1"}, EffectiveFrom: effective},
		}},
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=route-strategy"))

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Versions []map[string]json.RawMessage `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if len(body.Versions) != 2 {
		t.Fatalf("versions = %s", response.Body.String())
	}
	if string(body.Versions[0]["rankingForm"]) != `"COST_SINGLE_DIMENSION"` {
		t.Fatalf("声明过形态的版本没透出形态：%s", response.Body.String())
	}
	if _, present := body.Versions[1]["rankingForm"]; present {
		t.Fatalf("没声明形态的版本长出了 rankingForm：%s", response.Body.String())
	}
	if string(body.Versions[0]["comparisonCurrency"]) != `"CNY"` {
		t.Fatalf("登了比较币种的版本没透出币种：%s", response.Body.String())
	}
	if string(body.Versions[0]["autoRerouteForm"]) != `"COST_IMPROVEMENT"` || string(body.Versions[0]["autoRerouteImprovementThresholdMinor"]) != "500" {
		t.Fatalf("自动改路两格没有照登交出：%s", response.Body.String())
	}
	if _, present := body.Versions[1]["autoRerouteForm"]; present {
		t.Fatalf("没声明自动改路的版本长出了 autoRerouteForm：%s", response.Body.String())
	}
	if _, present := body.Versions[1]["comparisonCurrency"]; present {
		t.Fatalf("没登比较币种的版本长出了 comparisonCurrency：%s", response.Body.String())
	}
}

// Covers: ADR-0148 决定二、五的查阅半边——服务区域版本登的覆盖与节点角色随行透出；没登覆盖的版本整格
// 缺席而不是给一份空覆盖，读的人分得出「覆盖整个国家」与「还没登覆盖」。
func TestServiceAreaVersionsShowTheirCoverage(t *testing.T) {
	effective := time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25},
		&stubCatalogReader{areas: []ports.ServiceAreaDefinitionVersion{
			{Code: "area-covered", Version: 1, EffectiveFrom: effective,
				HasCoverage: true, CoverageCountry: "CN", PostalPrefixes: []string{"10"},
				OriginNodes: []string{"node-a"}},
			{Code: "area-bare", Version: 1, EffectiveFrom: effective},
		}},
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=service-area"))

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Versions []map[string]json.RawMessage `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if len(body.Versions) != 2 {
		t.Fatalf("versions = %s", response.Body.String())
	}
	if got := string(body.Versions[0]["coverage"]); got !=
		`{"country":"CN","postalPrefixes":["10"],"originNodes":["node-a"]}` {
		t.Fatalf("登过覆盖的版本透出 %s", got)
	}
	if _, present := body.Versions[1]["coverage"]; present {
		t.Fatalf("没登覆盖的版本长出了 coverage：%s", response.Body.String())
	}
}

// Covers: ADR-0022/ADR-0029 — 读不回是答案未形成（5xx），不伪装成空族：前者该重试，
// 后者是终局答案。
func TestAFailingCatalogueReadIsNoAnswerRatherThanAnEmptyFamily(t *testing.T) {
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25},
		&stubCatalogReader{err: errors.New("connection refused")},
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=route-strategy"))

	if response.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusInternalServerError)
	}
	if got := problemCode(t, response); got != "NO_ANSWER_FORMED" {
		t.Fatalf("code = %q, want NO_ANSWER_FORMED", got)
	}
	assertNoOutcome(t, response)
}

func problemDetailText(t *testing.T, response *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Error struct {
			Detail string `json:"detail"`
		} `json:"error"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode problem response %s: %v", response.Body.Bytes(), err)
	}
	return body.Error.Detail
}

// assertUnconfiguredCatalogueRefusal 断言渠道未配置时这一问答 403，且与写对的一问逐字节相同：family 与其余查询参数
// 都在 Intake 之后才读（ADR-0055 决定三），没有凭据的调用方从答复里探不出任何查询面。
func assertUnconfiguredCatalogueRefusal(t *testing.T, query string) {
	t.Helper()
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(networkhttp.UnconfiguredIntake{}, unreachableCatalogReader{t: t})
	answer := func(query string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, catalogRequest(t, query))
		return response
	}
	got, wellFormed := answer(query), answer("?family=node")
	if got.Code != http.StatusForbidden || got.Body.String() != wellFormed.Body.String() {
		t.Fatalf("%s：未配置渠道答 %d %s，want 与写对的一问同答 403 %s", query, got.Code, got.Body.String(), wellFormed.Body.String())
	}
}

// Covers: ADR-0144 决定四「未知参数键 → MALFORMED_REQUEST」——自报的 tenant / limit 从前被忽略，
// 如今是集外键（越权风险点 2 预告过的收紧）：配置了的渠道上答 400 带理由散文，读口不被触到；渠道未配置时
// 与写对的一问同答 403。
func TestSelfReportedScopeParametersAreRefused(t *testing.T) {
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "SYN-TENANT-1", limit: 25},
		unreachableCatalogReader{t: t},
	)
	for _, query := range []string{"?family=node&tenant=SYN-TENANT-9", "?family=node&limit=9999"} {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, catalogRequest(t, query))
		if response.Code != http.StatusBadRequest || problemCode(t, response) != "MALFORMED_REQUEST" {
			t.Fatalf("%s: %d %s", query, response.Code, response.Body.String())
		}
		if problemDetailText(t, response) == "" {
			t.Fatalf("%s: 400 没带理由散文", query)
		}
		assertUnconfiguredCatalogueRefusal(t, query)
	}
}

// Covers: ADR-0144 决定三、四、一——集外排序维、词表外筛选值、别族或换条件后的游标、超长的 q，在配置了的
// 渠道上答 400，detail 带理由散文，读口不被触到；渠道未配置时与写对的一问同答 403。
func TestMalformedQueryParametersAreRefusedWithAReason(t *testing.T) {
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "SYN-TENANT-1", limit: 25},
		unreachableCatalogReader{t: t},
	)
	nodeQuery, err := ports.NodeVersionCatalogue.Decode(nil)
	if err != nil {
		t.Fatal(err)
	}
	nodeCursor, err := nodeQuery.CursorAfter(cataloguepage.Position{
		Value: "SYN-NODE-01", Identity: []string{"SYN-NODE-01", "1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	cases := map[string]string{
		"集外排序维":    "?family=node&sort=businessTimezone",
		"词表外筛选值":   "?family=service-calendar&targetKind=AREA",
		"集外筛选维":    "?family=line&applicableScope=SYN-SCOPE",
		"别族的游标":    "?family=line&after=" + nodeCursor,
		"换条件后的旧游标": "?family=node&code=SYN-NODE-02&after=" + nodeCursor,
		"超长的 q":    "?family=node&q=" + strings.Repeat("S", cataloguepage.MaxKeywordRunes+1),
		"坏转义":      "?family=node&q=%zz",
	}
	for name, query := range cases {
		t.Run(name, func(t *testing.T) {
			response := httptest.NewRecorder()
			endpoint.ServeHTTP(response, catalogRequest(t, query))
			if response.Code != http.StatusBadRequest || problemCode(t, response) != "MALFORMED_REQUEST" {
				t.Fatalf("%d %s", response.Code, response.Body.String())
			}
			if problemDetailText(t, response) == "" {
				t.Fatalf("400 没带理由散文：%s", response.Body.String())
			}
			assertUnconfiguredCatalogueRefusal(t, query)
		})
	}
}

// Covers: ADR-0144 决定六——端点按所选族的声明解出查询对象原样交给读口：排序、筛选（维内多值）、q。
func TestTheDecodedQueryReachesTheReader(t *testing.T) {
	reader := &stubCatalogReader{}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader,
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t,
		"?family=connection&sort=-effectiveFrom&fromNode=SYN-NODE-02&fromNode=SYN-NODE-01&q=%20SYN%20"))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	got := reader.gotQuery
	if got.Sort != (cataloguepage.Sort{Field: "effectiveFrom", Descending: true}) {
		t.Fatalf("排序走样：%v", got.Sort)
	}
	if want := []string{"SYN-NODE-01", "SYN-NODE-02"}; !reflect.DeepEqual(got.Filters["fromNode"], want) {
		t.Fatalf("筛选走样：%v", got.Filters)
	}
	if got.Keyword != "SYN" || got.After != nil {
		t.Fatalf("q 或游标走样：%+v", got)
	}
}

// Covers: ADR-0144 决定五——答复的 page 由读口的下一游标与总数拼成，size 回显作用域给的页大小；
// 把 next 原样带回 after，读口收到的就是上一页末行的位置。
func TestTheAnswerCarriesThePageAndItsCursorComesBack(t *testing.T) {
	last := cataloguepage.Position{Value: "SYN-NODE-07", Identity: []string{"SYN-NODE-07", "3"}}
	reader := &stubCatalogReader{
		total: 42,
		next: func(query cataloguepage.Query) string {
			cursor, err := query.CursorAfter(last)
			if err != nil {
				t.Fatalf("替身编游标：%v", err)
			}
			return cursor
		},
	}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(
		grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader,
	)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=node&code=SYN-NODE-07"))
	var body struct {
		Page struct {
			Size  int     `json:"size"`
			Next  *string `json:"next"`
			Total *int64  `json:"total"`
		} `json:"page"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Page.Size != 25 || body.Page.Next == nil || body.Page.Total == nil || *body.Page.Total != 42 {
		t.Fatalf("page 走样：%s", response.Body.String())
	}

	response = httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=node&code=SYN-NODE-07&after="+*body.Page.Next))
	if response.Code != http.StatusOK {
		t.Fatalf("带回游标：status = %d body = %s", response.Code, response.Body.String())
	}
	if reader.gotQuery.After == nil || !reflect.DeepEqual(*reader.gotQuery.After, last) {
		t.Fatalf("读口收到的位置：%+v，应为 %+v", reader.gotQuery.After, last)
	}
}

// Covers: ADR-0189 —— 线路行并入这一页各版本的逐段成本依据与段计价区域；没登的那一版两格都是空数组而不缺席，
// 人在页面上才分得清「这一段没登」与「读口没给」。
func TestLineRowsCarryTheirLegCostBasesAndPricingZones(t *testing.T) {
	registered := ports.LineVersionKey{Code: "SYN-LINE-1", Version: 2}
	reader := &stubCatalogReader{
		lines: []ports.LineDefinitionVersion{
			{Code: "SYN-LINE-1", Version: 2, Segments: []string{"SYN-CONN-A-B", "SYN-CONN-B-C"}, BusinessTimezone: "Asia/Shanghai", EffectiveFrom: endpointBaseAt},
			{Code: "SYN-LINE-1", Version: 1, Segments: []string{"SYN-CONN-A-B"}, BusinessTimezone: "Asia/Shanghai", EffectiveFrom: endpointBaseAt},
		},
		legs: map[ports.LineVersionKey]ports.LineLegs{
			registered: {
				CostBases: []ports.LineSegmentCostBasis{{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-1/1"}},
				Zones:     []ports.LegPricingZone{{SegmentIndex: 0, Zone: "SYN-ZONE-A", Basis: "SYN-BASIS-ZONE-1"}},
			},
		},
	}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=line"))

	var body struct {
		Versions []struct {
			Version   int32            `json:"version"`
			CostBases *json.RawMessage `json:"costBases"`
			Zones     *json.RawMessage `json:"legPricingZones"`
		} `json:"versions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || len(body.Versions) != 2 {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if got := string(*body.Versions[0].CostBases); got != `[{"segmentIndex":0,"kind":"SUPPLIER_BUY_PLAN","reference":"SYN-PLAN-1/1"}]` {
		t.Fatalf("第二版的逐段成本走样：%s", got)
	}
	if got := string(*body.Versions[0].Zones); got != `[{"segmentIndex":0,"zone":"SYN-ZONE-A","basis":"SYN-BASIS-ZONE-1"}]` {
		t.Fatalf("第二版的段计价区域走样：%s", got)
	}
	if body.Versions[1].CostBases == nil || string(*body.Versions[1].CostBases) != "[]" ||
		body.Versions[1].Zones == nil || string(*body.Versions[1].Zones) != "[]" {
		t.Fatalf("没登的那一版要两格都是空数组：%s", response.Body.String())
	}
}

// Covers: 逐段明细并读读不动与列表读不动同格——答案未形成，不交回一页缺了明细的线路冒充「都没登」。
func TestLineLegsUnreadableIsNoAnswerFormed(t *testing.T) {
	reader := &stubCatalogReader{
		lines:   []ports.LineDefinitionVersion{{Code: "SYN-LINE-1", Version: 1, Segments: []string{"SYN-CONN-A-B"}, EffectiveFrom: endpointBaseAt}},
		legsErr: errors.New("库连不上"),
	}
	endpoint := networkhttp.NewQueryNetworkCatalogEndpoint(grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, reader)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, catalogRequest(t, "?family=line"))
	if response.Code != http.StatusInternalServerError || problemCode(t, response) != "NO_ANSWER_FORMED" {
		t.Fatalf("答 %d %s，想要 500 NO_ANSWER_FORMED", response.Code, response.Body.String())
	}
}
