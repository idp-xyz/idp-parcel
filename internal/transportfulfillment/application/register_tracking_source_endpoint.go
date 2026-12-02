package application

import (
	"context"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// TrackingSourceEndpointRegistrationOutcome 是登记轨迹源端点的结果代数。只有两格：每次登记都是一条新修订，没有重放与
// 冲突可分——同一份内容再登一遍只是多一条内容相同的修订，读口取最新一条，结果不变。
type TrackingSourceEndpointRegistrationOutcome uint8

const (
	TrackingSourceEndpointRegistrationOutcomeInvalid TrackingSourceEndpointRegistrationOutcome = iota
	TrackingSourceEndpointRegistered
	TrackingSourceEndpointRegistrationNotAccepted
)

func (outcome TrackingSourceEndpointRegistrationOutcome) String() string {
	switch outcome {
	case TrackingSourceEndpointRegistered:
		return "ENDPOINT_REGISTERED"
	case TrackingSourceEndpointRegistrationNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	default:
		return ""
	}
}

// RegisterTrackingSourceEndpointCommand 携带一个轨迹源端点的全部输入，词与时长都是登记方给的原样；成不成立由领域构造门答。
type RegisterTrackingSourceEndpointCommand struct {
	TenantID           domain.TenantID
	Source             string
	Kind               string
	Endpoint           string
	CredentialVar      string
	Timeout            time.Duration
	Assigner           string
	PullInterval       time.Duration
	PullWindow         time.Duration
	MaxSubjectsPerBeat int
}

type RegisterTrackingSourceEndpointResult struct {
	outcome   TrackingSourceEndpointRegistrationOutcome
	record    ports.TrackingSourceEndpointRecord
	hasRecord bool
	refusal   string
}

func (result RegisterTrackingSourceEndpointResult) Outcome() TrackingSourceEndpointRegistrationOutcome {
	return result.outcome
}

// Record 只在`已登记`时给出落成的那一条修订。
func (result RegisterTrackingSourceEndpointResult) Record() (ports.TrackingSourceEndpointRecord, bool) {
	return result.record, result.hasRecord
}

// Refusal 只在`未受理`时非空：哪一格不成立。登记的人就在跟前，说清楚比让他猜省事；这句话里没有任何别的租户的东西。
func (result RegisterTrackingSourceEndpointResult) Refusal() string { return result.refusal }

type RegisterTrackingSourceEndpointDeps struct {
	Endpoints ports.TrackingSourceEndpointRegistry
	Clock     ports.Clock
}

// RegisterTrackingSourceEndpointHandler 是轨迹源端点登记册的写侧编排。没有意图交付：端点是本上下文自己的实例参数，
// 拉取节拍每一拍来读。
type RegisterTrackingSourceEndpointHandler struct {
	deps RegisterTrackingSourceEndpointDeps
}

func NewRegisterTrackingSourceEndpointHandler(deps RegisterTrackingSourceEndpointDeps) (*RegisterTrackingSourceEndpointHandler, error) {
	if deps.Endpoints == nil || deps.Clock == nil {
		return nil, fmt.Errorf("transport fulfillment: tracking source endpoint registration needs a registry and a clock")
	}
	return &RegisterTrackingSourceEndpointHandler{deps: deps}, nil
}

// Register 登一条修订：受理（领域构造门）→ 落库。登记册读不动原样上抛——那不是一个业务答案。
func (handler *RegisterTrackingSourceEndpointHandler) Register(
	ctx context.Context,
	command RegisterTrackingSourceEndpointCommand,
) (RegisterTrackingSourceEndpointResult, error) {
	endpoint, err := trackingSourceEndpointFrom(command)
	if err != nil {
		return RegisterTrackingSourceEndpointResult{outcome: TrackingSourceEndpointRegistrationNotAccepted, refusal: err.Error()}, nil
	}
	record := ports.TrackingSourceEndpointRecord{Endpoint: endpoint, RegisteredAt: handler.deps.Clock.Now()}
	record.Revision, err = handler.deps.Endpoints.Register(ctx, endpoint, record.RegisteredAt)
	if err != nil {
		return RegisterTrackingSourceEndpointResult{}, fmt.Errorf("register tracking source endpoint: %w", err)
	}
	return RegisterTrackingSourceEndpointResult{outcome: TrackingSourceEndpointRegistered, record: record, hasRecord: true}, nil
}

func trackingSourceEndpointFrom(command RegisterTrackingSourceEndpointCommand) (domain.TrackingSourceEndpoint, error) {
	none := domain.TrackingSourceEndpoint{}
	source, err := domain.NewTrackingSourceReference(strings.TrimSpace(command.Source))
	if err != nil {
		return none, err
	}
	kind, err := domain.NewTrackingSourceKind(command.Kind)
	if err != nil {
		return none, err
	}
	assigner, err := domain.NewCredentialAssignerReference(strings.TrimSpace(command.Assigner))
	if err != nil {
		return none, err
	}
	return domain.NewTrackingSourceEndpoint(domain.TrackingSourceEndpointSpec{
		Tenant: command.TenantID, Source: source, Kind: kind, Endpoint: command.Endpoint, CredentialVar: command.CredentialVar,
		Timeout: command.Timeout, Assigner: assigner, PullInterval: command.PullInterval, PullWindow: command.PullWindow,
		MaxSubjectsPerBeat: command.MaxSubjectsPerBeat,
	})
}
