package commercialhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// ChannelAccountUseReader 是渠道账号使用授权目录与修订历史两个端点消费的读口，判据在 ports.ChannelAccountUseCatalogueRead。
type ChannelAccountUseReader interface {
	ListChannelAccountUses(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.ChannelAccountUseRow], error)
	ListChannelAccountUseRevisions(
		ctx context.Context,
		tenant domain.TenantID,
		authorization domain.ChannelAccountUseAuthorizationID,
	) ([]ports.ChannelAccountUseRow, error)
}

// 编译期锁缝：读口形状与端口保持一致。
var _ ChannelAccountUseReader = ports.ChannelAccountUseCatalogueRead(nil)

const (
	outcomeChannelAccountUsesListed         = "CHANNEL_ACCOUNT_USES_LISTED"
	outcomeChannelAccountUseRevisionsListed = "CHANNEL_ACCOUNT_USE_REVISIONS_LISTED"
)

// channelAccountUseIDPathValue 是路由模式里的路径参数名；装配点的 Pattern 与这里必须同字。
const channelAccountUseIDPathValue = "authorizationId"

// NewQueryChannelAccountUsesEndpoint 交回渠道账号使用授权目录查阅的 HTTP 入口（GET /commercial-channel-account-uses）。行是
// 各笔授权的最新修订；查询参数按 ports.ChannelAccountUsePages 解码，在 Intake 之后（未配置对一切请求同答 403，ADR-0055）。
func NewQueryChannelAccountUsesEndpoint(
	intake CommercialCatalogueIntake,
	reader ChannelAccountUseReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		pageQuery, err := ports.ChannelAccountUsePages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListChannelAccountUses(request.Context(), query.Scope.Tenant(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]channelAccountUseBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, channelAccountUseBodyOf(row))
		}
		writeJSON(response, http.StatusOK, channelAccountUseListResponse{
			Outcome:            outcomeChannelAccountUsesListed,
			ChannelAccountUses: bodies,
			Page:               page.Page(query.Limit),
		})
	})
}

// NewQueryChannelAccountUseRevisionsEndpoint 交回一笔授权的修订链（GET /commercial-channel-account-uses/{authorizationId}/revisions）：
// 首次登记、改有效期、撤销各是一笔。不在册答 200 + 空数组，理由同 NewQueryProductChannelMappingRevisionsEndpoint。
func NewQueryChannelAccountUseRevisionsEndpoint(
	intake CommercialCatalogueIntake,
	reader ChannelAccountUseReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		authorization, err := domain.NewChannelAccountUseAuthorizationID(request.PathValue(channelAccountUseIDPathValue))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		rows, err := reader.ListChannelAccountUseRevisions(request.Context(), query.Scope.Tenant(), authorization)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]channelAccountUseBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, channelAccountUseBodyOf(row))
		}
		writeJSON(response, http.StatusOK, channelAccountUseRevisionListResponse{
			Outcome:         outcomeChannelAccountUseRevisionsListed,
			AuthorizationID: authorization.String(),
			Revisions:       bodies,
		})
	})
}

type channelAccountUseRevisionListResponse struct {
	Outcome         string                  `json:"outcome"`
	AuthorizationID string                  `json:"authorizationId"`
	Revisions       []channelAccountUseBody `json:"revisions"`
}

type channelAccountUseListResponse struct {
	Outcome            string                  `json:"outcome"`
	ChannelAccountUses []channelAccountUseBody `json:"channelAccountUses"`
	Page               cataloguepage.Page      `json:"page"`
}

// channelAccountUseBody 逐字段透出一笔修订；键名与登记口载荷同名（account、grantor、grantee、channel、scope），撤销三格只在
// 撤销后在场。
type channelAccountUseBody struct {
	TenantID          string `json:"tenantId"`
	AuthorizationID   string `json:"authorizationId"`
	Revision          int    `json:"revision"`
	Account           string `json:"account"`
	Grantor           string `json:"grantor"`
	Grantee           string `json:"grantee"`
	Channel           string `json:"channel"`
	Scope             string `json:"scope"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	Status            string `json:"status"`
	PublishedAt       string `json:"publishedAt"`
	RevokedAt         string `json:"revokedAt,omitempty"`
	RevocationBasis   string `json:"revocationBasis,omitempty"`
	RegisteredAt      string `json:"registeredAt"`
}

func channelAccountUseBodyOf(row ports.ChannelAccountUseRow) channelAccountUseBody {
	body := channelAccountUseBody{
		TenantID:          row.TenantID,
		AuthorizationID:   row.AuthorizationID,
		Revision:          row.Revision,
		Account:           row.ChannelAccountID,
		Grantor:           row.GrantorPartyID,
		Grantee:           row.GranteePartyID,
		Channel:           row.ChannelProductID,
		Scope:             row.Scope,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		Status:            row.Status,
		PublishedAt:       rfc3339(row.PublishedAt),
		RegisteredAt:      rfc3339(row.RegisteredAt),
	}
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	if row.HasRevocation {
		body.RevokedAt = rfc3339(row.RevokedAt)
		body.RevocationBasis = row.RevocationBasis
	}
	return body
}
