package pricinghttp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 计价费用代码目录的两个在线口：登记 `/pricing-charge-code-registrations` 与列出 `/pricing-charge-codes`。目录由财务在管理台
// 「账务 → 费用代码」一页统一维护，数据仍归计价保管（价卡、仓储计费方案登记时按它核码）。登记是登记册配置写；列出挂查阅行
// Intake，价卡编辑器、试算与结算的费用项目映射都按它显示名称、给候选，并带上每个码此刻用在几张价卡、几个仓储计费方案上。

// ChargeCodeRegistrationIntake 把一次已认证的接入请求翻译成目录登记命令。租户只来自认证结果。
type ChargeCodeRegistrationIntake interface {
	IntakeChargeCodeRegistration(ctx context.Context, request *http.Request) (application.RegisterChargeCodeCommand, error)
}

// ChargeCodeRegistrar 是登记口转交的编排；事务边界在装配侧给出。
type ChargeCodeRegistrar interface {
	Handle(ctx context.Context, command application.RegisterChargeCodeCommand) (application.RegisterChargeCodeResult, error)
}

// ChargeCodeListReader 是列出口消费的读口。
type ChargeCodeListReader interface {
	Handle(ctx context.Context, tenant domain.TenantID) ([]application.ChargeCodeListing, error)
}

var (
	_ ChargeCodeRegistrationIntake = (*OperatorRegistryIntake)(nil)
	_ ChargeCodeListReader         = (*application.ListChargeCodesHandler)(nil)
)

// ChargeCodePayload 是登记载荷，与受控登记口 parcel-pricing-register -kind charge-code 的文档同形，只少 tenantId 一格、多 seenRevision
// 一格：照着哪一版登的，见 domain.ChargeCodeSeenRevision。
type ChargeCodePayload struct {
	ChargeCode   string `json:"chargeCode"`
	Name         string `json:"name"`
	SeenRevision *int   `json:"seenRevision,omitempty"`
}

// DecodeChargeCodePayload 封闭解码：未知键与尾随内容都答坏报文。
func DecodeChargeCodePayload(body io.Reader) (ChargeCodePayload, error) {
	var payload ChargeCodePayload
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&payload); err != nil {
		return ChargeCodePayload{}, fmt.Errorf("%w: charge code payload: %v", ErrMalformedRequest, err)
	}
	if decoder.More() {
		return ChargeCodePayload{}, fmt.Errorf("%w: charge code payload: trailing content", ErrMalformedRequest)
	}
	return payload, nil
}

func (intake *OperatorRegistryIntake) IntakeChargeCodeRegistration(ctx context.Context, request *http.Request) (application.RegisterChargeCodeCommand, error) {
	operator, body, err := intake.authenticate(ctx, request)
	if err != nil {
		return application.RegisterChargeCodeCommand{}, err
	}
	if operator.Tenant.String() == "" {
		return application.RegisterChargeCodeCommand{}, ErrOperatorIdentityMissing
	}
	payload, err := DecodeChargeCodePayload(body)
	if err != nil {
		return application.RegisterChargeCodeCommand{}, err
	}
	return application.RegisterChargeCodeCommand{Tenant: operator.Tenant, Code: payload.ChargeCode, Name: payload.Name, SeenRevision: payload.SeenRevision}, nil
}

type chargeCodeRegistrationAnswer struct {
	Outcome    string `json:"outcome"`
	ChargeCode string `json:"chargeCode,omitempty"`
	Field      string `json:"field,omitempty"`
	Cause      string `json:"cause,omitempty"`
}

// NewRegisterChargeCodeEndpoint 交回目录登记的 HTTP 入口。判据同本包其余登记口：`已登记`取 201，重放、`未受理`与别人刚登过的
// 冲突是治理答案取 200。
func NewRegisterChargeCodeEndpoint(intake ChargeCodeRegistrationIntake, registrar ChargeCodeRegistrar) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeChargeCodeRegistration(request.Context(), request)
		if err != nil {
			writeRegistrationIntakeProblem(response, err)
			return
		}
		result, err := registrar.Handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		answer := chargeCodeRegistrationAnswer{Outcome: string(result.Outcome), Field: result.Field, Cause: result.Cause}
		if result.Outcome != application.ChargeCodeNotAccepted {
			answer.ChargeCode = command.Code
		}
		status := http.StatusOK
		if result.Outcome == application.ChargeCodeRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, answer)
	})
}

const outcomeChargeCodesListed = "CHARGE_CODES_LISTED"

type chargeCodeListResponse struct {
	Outcome string           `json:"outcome"`
	Items   []chargeCodeBody `json:"items"`
}

// chargeCodeBody 是目录上一个代码的最新一版。名称为空（迁移收进来还没起名）时缺键；内置码没登过时没有版次与登记时刻。
// 几个在用数总在场，零也照写：零是「此刻没有在用的卡出这个码」，与缺键不是一回事。
type chargeCodeBody struct {
	ChargeCode          string `json:"chargeCode"`
	Name                string `json:"name,omitempty"`
	Revision            int    `json:"revision,omitempty"`
	RegisteredAt        string `json:"registeredAt,omitempty"`
	BuiltIn             bool   `json:"builtIn,omitempty"`
	PriceCardsInUse     int    `json:"priceCardsInUse"`
	SellPriceCardsInUse int    `json:"sellPriceCardsInUse"`
	WarehousePlansInUse int    `json:"warehousePlansInUse"`
}

// NewQueryChargeCodesEndpoint 交回目录列出的 HTTP 入口。一个租户的代码以十计，不分页。
func NewQueryChargeCodesEndpoint(intake PricingCatalogueIntake, reader ChargeCodeListReader) http.Handler {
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
		listings, err := reader.Handle(request.Context(), query.Scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		items := make([]chargeCodeBody, 0, len(listings))
		for _, listing := range listings {
			body := chargeCodeBody{
				ChargeCode: listing.Code, Name: listing.Name, Revision: listing.Revision, BuiltIn: listing.BuiltIn,
				PriceCardsInUse: listing.InUse.PriceCards, SellPriceCardsInUse: listing.InUse.SellPriceCards, WarehousePlansInUse: listing.InUse.WarehousePlans,
			}
			if !listing.RegisteredAt.IsZero() {
				body.RegisteredAt = rfc3339(listing.RegisteredAt)
			}
			items = append(items, body)
		}
		writeJSON(response, http.StatusOK, chargeCodeListResponse{Outcome: outcomeChargeCodesListed, Items: items})
	})
}
