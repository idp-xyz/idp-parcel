package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件是轨迹的拉取节拍：对每个登记了轨迹源端点的租户，挑出此刻该问的外部承运凭证，逐份经那家源的适配器问一次，把
// 交回的素材逐条交给收编执行器（AdoptTrackingMaterialHandler），再在拉取册上记下问过。
//
// 它不解释任何素材：哪条成事实、有效时间怎么判、凭证指向谁，都是收编执行器的事——与手工录入口后面的是同一只。它管的
// 只有「此刻该问谁、问完记一笔」。
//
// 三条纪律：
//   - 一份凭证问过之后，不论那一次落在哪一格，都要等满一个拉取间隔再问（ADR-0090：`答案未确定`不在同一拍里重拉；
//     间隔多长是租户取值）。
//   - 源每次都把一份凭证的全部轨迹交回来。重复的那些靠收编执行器按（源，源事件）认出来，本编排不记「上次看到第几条」。
//   - 一个源出错不拖累别的源；出错的合进这一拍的错误里交回，下一拍再来。一份凭证的素材没收编成、问过没记下，同一个
//     源的别的凭证照问；源这一次没给出答复（请求没被接下、说不清）则这一拍对它收手——对端不答时每问一份都要等到
//     超时，一份一份问下去，排在它后面的别的租户的源都得陪着等。

// ErrTrackingSourceNotReady 标明一个登记了的轨迹源这一拍没法问：产品里没有它登记的那家适配器、适配器自查出配置没齐、
// 或这家源不提供拉取。这一拍什么也没发出去；续办是补登端点或在运行环境里配上凭据。
var ErrTrackingSourceNotReady = errors.New("transport fulfillment: tracking source is not ready to be pulled")

// trackingPullPageLimit 是对一份凭证一次最多翻几页。源交回的游标由它的适配器解释；翻不完的留到下一个间隔。
const trackingPullPageLimit = 10

// TrackingSourceResolver 按轨迹源端点上的 kind 交回那家适配器；产品里没有这家即 found 为假。
type TrackingSourceResolver interface {
	SourceFor(kind domain.TrackingSourceKind) (ports.TrackingSource, bool)
}

// TrackingMaterialAdopter 是收编一条素材的那一步，**已套事务壳**：一条素材一笔。
type TrackingMaterialAdopter interface {
	Adopt(ctx context.Context, material ports.TrackingMaterial) (AdoptTrackingMaterialResult, error)
}

// TrackingPullSummary 是一拍做了什么：问了几个源、几份凭证，拉回几条素材，其中几条新成了事实。
type TrackingPullSummary struct {
	Sources     int
	Credentials int
	Materials   int
	Adopted     int
}

type PullTrackingDeps struct {
	Endpoints ports.TrackingSourceEndpointRegistry
	// Pulls 的 RecordPull 要事务：装配点交入已套壳的那一只。
	Pulls   ports.TrackingPullLedger
	Sources TrackingSourceResolver
	Adopter TrackingMaterialAdopter
	Clock   ports.Clock
}

type PullTrackingHandler struct {
	deps PullTrackingDeps
}

func NewPullTrackingHandler(deps PullTrackingDeps) (*PullTrackingHandler, error) {
	if deps.Endpoints == nil || deps.Pulls == nil || deps.Sources == nil || deps.Adopter == nil || deps.Clock == nil {
		return nil, errors.New("transport fulfillment: tracking pull needs endpoints, a pull ledger, sources, an adopter and a clock")
	}
	return &PullTrackingHandler{deps: deps}, nil
}

// PullDue 跑一拍。交回的 error 是这一拍里各处出的错合起来的；Summary 照样有效——出错的之外都做完了。
func (handler *PullTrackingHandler) PullDue(ctx context.Context) (TrackingPullSummary, error) {
	var summary TrackingPullSummary
	records, err := handler.deps.Endpoints.ListEveryCurrent(ctx)
	if err != nil {
		return summary, fmt.Errorf("pull tracking: %w", err)
	}
	var failures []error
	for _, record := range records {
		if ctx.Err() != nil {
			break
		}
		if err := handler.pullSource(ctx, record.Endpoint, &summary); err != nil {
			failures = append(failures, fmt.Errorf("tracking source %s/%s: %w", record.Endpoint.Tenant(), record.Endpoint.Source(), err))
		}
	}
	return summary, errors.Join(failures...)
}

func (handler *PullTrackingHandler) pullSource(ctx context.Context, endpoint domain.TrackingSourceEndpoint, summary *TrackingPullSummary) error {
	source, known := handler.deps.Sources.SourceFor(endpoint.Kind())
	if !known || source == nil {
		return fmt.Errorf("%w: no adapter for kind %s", ErrTrackingSourceNotReady, endpoint.Kind())
	}
	timeout, err := outbound.NewCallTimeout(endpoint.Timeout())
	if err != nil {
		return err
	}
	configuration, err := outbound.NewChannelConfiguration(endpoint.Endpoint(), endpoint.CredentialVar(), timeout)
	if err != nil {
		return err
	}
	request := ports.TrackingPullRequest{
		Tenant: endpoint.Tenant(), Source: ports.TrackingSourceReference(endpoint.Source().String()), Configuration: configuration,
	}
	if readiness, checks := source.(ports.TrackingSourceReadiness); checks {
		if missing := readiness.MissingConfiguration(request); len(missing) > 0 {
			return fmt.Errorf("%w: missing %s", ErrTrackingSourceNotReady, strings.Join(missing, ", "))
		}
	}
	due, err := handler.deps.Pulls.DueCredentials(ctx, endpoint, handler.deps.Clock.Now())
	if err != nil {
		return err
	}
	if len(due) == 0 {
		return nil
	}
	summary.Sources++
	var failures []error
	for _, credential := range due {
		if ctx.Err() != nil {
			break
		}
		request.Subjects = []ports.TrackingSubject{{
			Tenant: endpoint.Tenant(), CredentialReference: credential.String(), CarrierReference: endpoint.Assigner().String(),
		}}
		answered, err := handler.pullCredential(ctx, source, request, endpoint, credential, summary)
		if err != nil {
			failures = append(failures, fmt.Errorf("credential %s: %w", credential, err))
		}
		if !answered {
			// 这家源这一次没给出答复（不提供拉取、请求没被接下、说不清）：问下一份多半也是同一句，而每问一份都要等到
			// 超时。这一拍对它收手；没问到的仍是该问的，下一拍最久没问的先问。
			break
		}
	}
	return errors.Join(failures...)
}

// pullCredential 对一份凭证问一次（源分页时翻到头或翻满上限），收编交回的素材，记一笔问过。第一个返回值说这家源这一次
// 给没给出答复：`受理`与`拒绝`（对端读过请求后的拒绝，刚买的面单还没有扫描时就是这一格）是答复；其余的——不提供拉取、
// `确证未受理`、`未配置`、`答案未确定`——不是，连同对端给的实据报进错误里。
func (handler *PullTrackingHandler) pullCredential(
	ctx context.Context,
	source ports.TrackingSource,
	request ports.TrackingPullRequest,
	endpoint domain.TrackingSourceEndpoint,
	credential domain.ExternalCarrierCredentialReference,
	summary *TrackingPullSummary,
) (bool, error) {
	var failures []error
	disposition := outbound.DispositionInvalid
	materials := 0
	for page := 0; page < trackingPullPageLimit; page++ {
		answer, err := source.Pull(ctx, request)
		if err != nil {
			// 适配器把线路上的事都该落进处置格；交 error 的只能是调用方的错。没形成处置就不记这一次，下一拍再问。
			return false, err
		}
		if answer.Support == ports.TrackingPullNotOfferedBySource {
			return false, fmt.Errorf("%w: the source does not offer pulling", ErrTrackingSourceNotReady)
		}
		disposition = answer.Outcome.Disposition()
		if disposition != outbound.Accepted && disposition != outbound.Rejected {
			failures = append(failures, fmt.Errorf("the source gave no answer (%s): %s", disposition, answer.Outcome.Evidence()))
		}
		if disposition != outbound.Accepted {
			break
		}
		for _, material := range answer.Materials {
			materials++
			result, err := handler.deps.Adopter.Adopt(ctx, material)
			switch {
			case err != nil:
				failures = append(failures, err)
			case result.Outcome() == TrackingFactAdopted || result.Outcome() == TrackingFactAdoptedPendingJudgment:
				summary.Adopted++
			case result.Outcome() == TrackingAdoptionUndecided:
				// 未决的那一条没落；源下一次还会把它交回来，不必在这里重试。
				failures = append(failures, fmt.Errorf("adoption undecided: %s", result.UndecidedReason()))
			}
		}
		if answer.NextCursor == "" {
			break
		}
		request.Cursor = answer.NextCursor
	}
	summary.Credentials++
	summary.Materials += materials
	if err := handler.deps.Pulls.RecordPull(ctx, ports.TrackingPullRecord{
		Tenant: endpoint.Tenant(), Source: endpoint.Source(), Credential: credential,
		PulledAt: handler.deps.Clock.Now(), Disposition: disposition, Materials: materials,
	}); err != nil {
		failures = append(failures, err)
	}
	return disposition == outbound.Accepted || disposition == outbound.Rejected, errors.Join(failures...)
}
