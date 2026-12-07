package commercialhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// ChannelProductReader 是渠道产品目录与修订历史两个端点消费的读口，判据在 ports.ChannelProductCatalogueRead。
type ChannelProductReader interface {
	ListChannelProducts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.ChannelProductRow], error)
	ListChannelProductRevisions(
		ctx context.Context,
		tenant domain.TenantID,
		channel domain.ChannelProductReference,
	) ([]ports.ChannelProductRow, error)
}

// 编译期锁缝：读口形状与端口保持一致。
var _ ChannelProductReader = ports.ChannelProductCatalogueRead(nil)

const (
	outcomeChannelProductsListed         = "CHANNEL_PRODUCTS_LISTED"
	outcomeChannelProductRevisionsListed = "CHANNEL_PRODUCT_REVISIONS_LISTED"
)

// channelProductIDPathValue 是路由模式里的路径参数名；装配点的 Pattern 与这里必须同字。
const channelProductIDPathValue = "channelProductId"

// NewQueryChannelProductsEndpoint 交回渠道产品目录查阅的 HTTP 入口（GET /commercial-channel-products）。行是各渠道产品的
// 最新修订；查询参数按 ports.ChannelProductPages 解码，在 Intake 之后（未配置对一切请求同答 403，ADR-0055）。
func NewQueryChannelProductsEndpoint(
	intake CommercialCatalogueIntake,
	reader ChannelProductReader,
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
		pageQuery, err := ports.ChannelProductPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListChannelProducts(request.Context(), query.Scope.Tenant(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]channelProductBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, channelProductBodyOf(row))
		}
		writeJSON(response, http.StatusOK, channelProductListResponse{
			Outcome:         outcomeChannelProductsListed,
			ChannelProducts: bodies,
			Page:            page.Page(query.Limit),
		})
	})
}

// NewQueryChannelProductRevisionsEndpoint 交回一个渠道产品的修订链（GET /commercial-channel-products/{channelProductId}/revisions）。
// 不在册答 200 + 空数组，理由同 NewQueryProductChannelMappingRevisionsEndpoint。
func NewQueryChannelProductRevisionsEndpoint(
	intake CommercialCatalogueIntake,
	reader ChannelProductReader,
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
		channel, err := domain.NewChannelProductReference(request.PathValue(channelProductIDPathValue))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		rows, err := reader.ListChannelProductRevisions(request.Context(), query.Scope.Tenant(), channel)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]channelProductBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, channelProductBodyOf(row))
		}
		writeJSON(response, http.StatusOK, channelProductRevisionListResponse{
			Outcome:          outcomeChannelProductRevisionsListed,
			ChannelProductID: channel.String(),
			Revisions:        bodies,
		})
	})
}

type channelProductListResponse struct {
	Outcome         string               `json:"outcome"`
	ChannelProducts []channelProductBody `json:"channelProducts"`
	Page            cataloguepage.Page   `json:"page"`
}

type channelProductRevisionListResponse struct {
	Outcome          string               `json:"outcome"`
	ChannelProductID string               `json:"channelProductId"`
	Revisions        []channelProductBody `json:"revisions"`
}

// channelProductBody 逐字段透出一笔修订。carrierPartyId 没声明时省略。
type channelProductBody struct {
	TenantID          string `json:"tenantId"`
	ChannelProductID  string `json:"channelProductId"`
	Revision          int    `json:"revision"`
	Name              string `json:"name"`
	ProviderPartyID   string `json:"providerPartyId"`
	CarrierPartyID    string `json:"carrierPartyId,omitempty"`
	Basis             string `json:"basis"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	RegisteredAt      string `json:"registeredAt"`
}

func channelProductBodyOf(row ports.ChannelProductRow) channelProductBody {
	body := channelProductBody{
		TenantID:          row.TenantID,
		ChannelProductID:  row.ChannelProductID,
		Revision:          row.Revision,
		Name:              row.Name,
		ProviderPartyID:   row.ProviderPartyID,
		CarrierPartyID:    row.CarrierPartyID,
		Basis:             row.Basis,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		RegisteredAt:      rfc3339(row.RegisteredAt),
	}
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	return body
}
