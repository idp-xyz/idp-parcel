package shipmenthttp

import (
	"context"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// ParcelNumbersReader 是按号码认包裹这一口消费的读口。
type ParcelNumbersReader interface {
	LookUpParcelNumbers(ctx context.Context, scope domain.ShipmentReadScope, numbers []string) ([]ports.ParcelNumberMatch, error)
}

var _ ParcelNumbersReader = ports.ParcelNumberLookup(nil)

// maxParcelNumbersPerLookup 与 maxParcelNumberLength 合起来把请求行留在常见代理的限度之内，理由同 maxShipmentRequestIDsPerLookup；超出是
// 坏请求、不截断——截断会让调用方把没问到的号当成认不出。
const (
	maxParcelNumbersPerLookup = 100
	maxParcelNumberLength     = 100
)

// NewQueryParcelNumbersEndpoint 交回按号码认包裹的入口（GET /shipment-parcel-numbers?numbers=甲,乙）。别的上下文的页面照单据录货时用它：
// 单据上抄来的号先认成包裹再登，抄错一位不会登出一件不存在的货。作用域与运单列表同一份；认不到的号不在答复里，仍答 LISTED。
func NewQueryParcelNumbersEndpoint(intake ShipmentRequestViewsIntake, reader ParcelNumbersReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeListQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		numbers, parsed := parcelNumbersOf(values["numbers"])
		if !parsed {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		matches, err := reader.LookUpParcelNumbers(request.Context(), query.Scope, numbers)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := parcelNumbersResponse{Outcome: outcomeListed, Matches: make([]parcelNumberMatchBody, 0, len(matches))}
		for _, match := range matches {
			body.Matches = append(body.Matches, parcelNumberMatchBody{
				Number: match.Number, Kind: string(match.Kind), Parcel: match.Parcel.String(), Cancelled: match.Cancelled,
				ShipmentRequestID: match.ShipmentRequestID.String(), DocumentNumber: match.DocumentNumber,
				CustomerAccountID: match.CustomerAccountID.String(),
			})
		}
		writeJSON(response, http.StatusOK, body)
	})
}

// parcelNumbersOf 解开 numbers：只认一格、逗号分隔，重复的去重；空段、过长或超出上限都答不成立。
func parcelNumbersOf(raw []string) ([]string, bool) {
	if len(raw) != 1 {
		return nil, false
	}
	parts := strings.Split(raw[0], ",")
	if len(parts) > maxParcelNumbersPerLookup {
		return nil, false
	}
	seen := make(map[string]bool, len(parts))
	numbers := make([]string, 0, len(parts))
	for _, part := range parts {
		number := strings.TrimSpace(part)
		if number == "" || len(number) > maxParcelNumberLength {
			return nil, false
		}
		if !seen[number] {
			seen[number] = true
			numbers = append(numbers, number)
		}
	}
	return numbers, true
}

type parcelNumbersResponse struct {
	Outcome string                  `json:"outcome"`
	Matches []parcelNumberMatchBody `json:"matches"`
}

type parcelNumberMatchBody struct {
	Number            string `json:"number"`
	Kind              string `json:"kind"`
	Parcel            string `json:"parcel"`
	Cancelled         bool   `json:"cancelled,omitempty"`
	ShipmentRequestID string `json:"shipmentRequestId"`
	DocumentNumber    string `json:"documentNumber,omitempty"`
	CustomerAccountID string `json:"customerAccountId"`
}
