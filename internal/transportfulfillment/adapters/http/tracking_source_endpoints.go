package tfhttp

import (
	"context"
	"math"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件是轨迹源的在线面：连接器端点的登记口（登记册配置写）与各家源现状的查阅口（主数据与运营查阅读）。端点登进来之后，拉取节拍
// （cmd/parcel-dispatch）每一拍按它去问那家源；这两个口自己不发起任何出向调用。

// TrackingSourceEndpointIntake 把已认证的接入请求翻译成登记命令。租户只来自认证结果。
type TrackingSourceEndpointIntake interface {
	IntakeTrackingSourceEndpointRegistration(ctx context.Context, request *http.Request) (application.RegisterTrackingSourceEndpointCommand, error)
}

var _ TrackingSourceEndpointIntake = (*OperatorRegistryIntake)(nil)

// TrackingSourceEndpointRegistrar 是本适配器转交的应用编排（事务壳在装配点）。
type TrackingSourceEndpointRegistrar interface {
	Register(
		ctx context.Context,
		command application.RegisterTrackingSourceEndpointCommand,
	) (application.RegisterTrackingSourceEndpointResult, error)
}

// TrackingSourceEndpointRegistrationPayload 是登记的线格式。source 是轨迹源（与有效时间规则、里程碑映射里登记的同一个词）；
// kind 是连接器；endpoint 是那家源的接口地址；credentialVar 是凭据在运行环境里的变量名（值不进来）；assigner 是外部承运
// 凭证登记册上的分配方——这个源只替它发出的凭证去问。时长都以整数传：timeoutMs 一次调用等多久，pullIntervalSeconds 同
// 一份凭证隔多久再问，pullWindowSeconds 一份凭证从适用起点起问多久为止；maxSubjectsPerBeat 一拍最多问几份。每一格都必填、
// 没有默认。
type TrackingSourceEndpointRegistrationPayload struct {
	Source              string `json:"source"`
	Kind                string `json:"kind"`
	Endpoint            string `json:"endpoint"`
	CredentialVar       string `json:"credentialVar"`
	TimeoutMs           int64  `json:"timeoutMs"`
	Assigner            string `json:"assigner"`
	PullIntervalSeconds int64  `json:"pullIntervalSeconds"`
	PullWindowSeconds   int64  `json:"pullWindowSeconds"`
	MaxSubjectsPerBeat  int    `json:"maxSubjectsPerBeat"`
}

// Command 把载荷连同信封给的租户翻成登记命令。这里不过领域构造门：成不成立由编排答`未受理`（200），不是坏请求。
func (payload TrackingSourceEndpointRegistrationPayload) Command(tenant domain.TenantID) (application.RegisterTrackingSourceEndpointCommand, error) {
	if tenant.String() == "" {
		return application.RegisterTrackingSourceEndpointCommand{}, ErrOperatorIdentityMissing
	}
	return application.RegisterTrackingSourceEndpointCommand{
		TenantID:           tenant,
		Source:             payload.Source,
		Kind:               payload.Kind,
		Endpoint:           payload.Endpoint,
		CredentialVar:      payload.CredentialVar,
		Timeout:            scaledDuration(payload.TimeoutMs, time.Millisecond),
		Assigner:           payload.Assigner,
		PullInterval:       scaledDuration(payload.PullIntervalSeconds, time.Second),
		PullWindow:         scaledDuration(payload.PullWindowSeconds, time.Second),
		MaxSubjectsPerBeat: payload.MaxSubjectsPerBeat,
	}, nil
}

// scaledDuration 把线上的整数格乘成时长。不为正的、乘出来装不下的都交回一个负数：领域门按「必须为正」拒掉它，不让溢出
// 回绕出来的数被当成一个成立的时长收下。
func scaledDuration(value int64, unit time.Duration) time.Duration {
	if value <= 0 || value > math.MaxInt64/int64(unit) {
		return -1
	}
	return time.Duration(value) * unit
}

func (intake *OperatorRegistryIntake) IntakeTrackingSourceEndpointRegistration(ctx context.Context, request *http.Request) (application.RegisterTrackingSourceEndpointCommand, error) {
	return registryCommand(ctx, intake, request, TrackingSourceEndpointRegistrationPayload.Command)
}

// trackingSourceEndpointBody 是一条端点修订的传输形。凭据只显示变量名。
type trackingSourceEndpointBody struct {
	Source              string `json:"source"`
	Kind                string `json:"kind"`
	Endpoint            string `json:"endpoint"`
	CredentialVar       string `json:"credentialVar"`
	TimeoutMs           int64  `json:"timeoutMs"`
	Assigner            string `json:"assigner"`
	PullIntervalSeconds int64  `json:"pullIntervalSeconds"`
	PullWindowSeconds   int64  `json:"pullWindowSeconds"`
	MaxSubjectsPerBeat  int    `json:"maxSubjectsPerBeat"`
	Revision            int64  `json:"revision"`
	RegisteredAt        string `json:"registeredAt"`
}

func trackingSourceEndpointBodyOf(record ports.TrackingSourceEndpointRecord) trackingSourceEndpointBody {
	endpoint := record.Endpoint
	return trackingSourceEndpointBody{
		Source:              endpoint.Source().String(),
		Kind:                endpoint.Kind().String(),
		Endpoint:            endpoint.Endpoint(),
		CredentialVar:       endpoint.CredentialVar(),
		TimeoutMs:           endpoint.Timeout().Milliseconds(),
		Assigner:            endpoint.Assigner().String(),
		PullIntervalSeconds: int64(endpoint.PullInterval() / time.Second),
		PullWindowSeconds:   int64(endpoint.PullWindow() / time.Second),
		MaxSubjectsPerBeat:  endpoint.MaxSubjectsPerBeat(),
		Revision:            record.Revision,
		RegisteredAt:        rfc3339(record.RegisteredAt),
	}
}

type trackingSourceEndpointRegistrationResponse struct {
	Outcome  string                      `json:"outcome"`
	Refusal  string                      `json:"refusal,omitempty"`
	Endpoint *trackingSourceEndpointBody `json:"endpoint,omitempty"`
}

// NewRegisterTrackingSourceEndpointEndpoint 交回登记口（POST /transport-fulfillment-tracking-source-endpoint-registrations）。
// 每次登记是一条新修订：落成答 201；不成立答 200 `INPUT_NOT_ACCEPTED` 并说哪一格。
func NewRegisterTrackingSourceEndpointEndpoint(intake TrackingSourceEndpointIntake, registrar TrackingSourceEndpointRegistrar) http.Handler {
	return commandEndpoint(func(request *http.Request) (application.RegisterTrackingSourceEndpointResult, error, bool) {
		command, err := intake.IntakeTrackingSourceEndpointRegistration(request.Context(), request)
		if err != nil {
			return application.RegisterTrackingSourceEndpointResult{}, err, false
		}
		result, err := registrar.Register(request.Context(), command)
		return result, err, true
	}, func(response http.ResponseWriter, result application.RegisterTrackingSourceEndpointResult) {
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := trackingSourceEndpointRegistrationResponse{Outcome: outcome, Refusal: result.Refusal()}
		status := http.StatusOK
		if record, present := result.Record(); present {
			endpoint := trackingSourceEndpointBodyOf(record)
			body.Endpoint = &endpoint
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}

// TrackingSourcesReader 是查阅口读的窄面。
type TrackingSourcesReader interface {
	ListTrackingSources(ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility) ([]ports.TrackingSourceOverview, error)
}

var _ TrackingSourcesReader = ports.TrackingSourceRead(nil)

// trackingSourceBody 是一家轨迹源的现状。rule、endpoint 与两个时刻没有即整键缺席：没有规则是报来的轨迹逐条等人判，没有端点是轨迹
// 靠手工录入，都不是缺数据。
type trackingSourceBody struct {
	Source          string                      `json:"source"`
	Rule            *trackingSourceRuleBody     `json:"rule,omitempty"`
	Endpoint        *trackingSourceEndpointBody `json:"endpoint,omitempty"`
	Pending         int64                       `json:"pending"`
	OldestPendingAt string                      `json:"oldestPendingAt,omitempty"`
	LastReceivedAt  string                      `json:"lastReceivedAt,omitempty"`
}

// trackingSourceRuleBody 是此刻在用的那一版有效时间规则，三件正文与登记口同词。
type trackingSourceRuleBody struct {
	Version           string `json:"version"`
	SourceTimeMeaning string `json:"sourceTimeMeaning"`
	Anchor            string `json:"anchor"`
	OffsetSeconds     int64  `json:"offsetSeconds"`
	RecordedAt        string `json:"recordedAt"`
}

type trackingSourceListResponse struct {
	Outcome string               `json:"outcome"`
	Sources []trackingSourceBody `json:"sources"`
}

const outcomeTrackingSourcesListed = "TRACKING_SOURCES_LISTED"

// NewQueryTrackingSourcesEndpoint 交回查阅口（GET /transport-fulfillment-tracking-sources）：本租户的各家轨迹源，各有没有规则、接没接
// 连接器、几条轨迹等人判、最近一条几时收到。一个租户的源是个位数到几十家，不收查询参数、不翻页。
func NewQueryTrackingSourcesEndpoint(intake CatalogueQueryIntake, reader TrackingSourcesReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		sources, err := reader.ListTrackingSources(request.Context(), query.Scope.Tenant(), query.Scope.Customers())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]trackingSourceBody, 0, len(sources))
		for _, source := range sources {
			body := trackingSourceBody{
				Source: source.Source, Pending: source.Pending,
				OldestPendingAt: optionalInstant(source.OldestPendingAt), LastReceivedAt: optionalInstant(source.LastReceivedAt),
			}
			if source.Rule != nil {
				content := source.Rule.Rule.Content()
				body.Rule = &trackingSourceRuleBody{
					Version: source.Rule.Rule.Version().String(), SourceTimeMeaning: content.SourceTimeMeaning.String(),
					Anchor: content.Anchor.String(), OffsetSeconds: int64(content.Offset / time.Second), RecordedAt: rfc3339(source.Rule.RecordedAt),
				}
			}
			if source.Endpoint != nil {
				endpoint := trackingSourceEndpointBodyOf(*source.Endpoint)
				body.Endpoint = &endpoint
			}
			bodies = append(bodies, body)
		}
		writeJSON(response, http.StatusOK, trackingSourceListResponse{Outcome: outcomeTrackingSourcesListed, Sources: bodies})
	})
}
