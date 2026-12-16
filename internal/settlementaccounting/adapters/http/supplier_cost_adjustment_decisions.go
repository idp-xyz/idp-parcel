package settlementhttp

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件是人工登记的预期成本的运营入口：登记、撤下与查看。登记与撤下凭一种单独授予的运营决定——登一笔等于认下
// 一笔评价算不出来的应付依据，能收账单、能审核的人不因此能登它。登记的人与时刻由服务端给，载荷里没有这两格。

// OperatorDecisionSupplierCostAdjustmentRegistration 是登记与撤下人工登记的预期成本。
const OperatorDecisionSupplierCostAdjustmentRegistration OperatorDecision = "SUPPLIER_COST_ADJUSTMENT_REGISTRATION"

// SupplierCostAdjustmentPayload 是登记口的线格式。adjustment 是调用方给这笔调整起的标识，同一标识同内容再投交回原来那
// 一笔；账单行点名它时写 `ADJ/` 加这个标识。kind 取 MEASUREMENT_CORRECTION（承运商按它的实测改了计费依据）或 SURCHARGE
// （加了一项附加费），或 CUSTOMS_FEE（某一批的报关费）、SERVICE_FEE（仓储、操作一类按协议结算的服务费）。金额按最小货币单位的整数
// 串发，必须为正。basis 是承运商给的理由、或这笔服务费怎么算出来的，original 是所凭的原件，都必带。
//
// parcels 是落在哪几件上；declaration 是报关批次，给了它就不给 parcels；服务费两样都不给，就是不分到包裹（整月仓租）。incurredAt
// 是服务发生的时刻，后两种必带、前两种不带。
type SupplierCostAdjustmentPayload struct {
	Adjustment  string   `json:"adjustment"`
	Supplier    string   `json:"supplier"`
	Parcels     []string `json:"parcels"`
	Declaration string   `json:"declaration"`
	IncurredAt  string   `json:"incurredAt"`
	FeeItem     string   `json:"feeItem"`
	Kind        string   `json:"kind"`
	Basis       string   `json:"basis"`
	Currency    string   `json:"currency"`
	AmountMinor string   `json:"amountMinor"`
	Original    string   `json:"original"`
}

// SupplierCostAdjustmentWithdrawalPayload 是撤下口的线格式：哪一笔、为什么撤。
type SupplierCostAdjustmentWithdrawalPayload struct {
	Adjustment string `json:"adjustment"`
	Reason     string `json:"reason"`
}

// SupplierCostAdjustmentIntake 译两个写口的请求。
type SupplierCostAdjustmentIntake interface {
	IntakeSupplierCostAdjustment(ctx context.Context, request *http.Request) (application.RegisterSupplierCostAdjustmentCommand, error)
	IntakeSupplierCostAdjustmentWithdrawal(ctx context.Context, request *http.Request) (application.WithdrawSupplierCostAdjustmentCommand, error)
}

var _ SupplierCostAdjustmentIntake = (*OperatorDecisionIntake)(nil)

// SupplierCostAdjuster 是两个写口转交的编排（事务壳在组合根）。
type SupplierCostAdjuster interface {
	RegisterSupplierCostAdjustment(ctx context.Context, command application.RegisterSupplierCostAdjustmentCommand) (application.SupplierCostAdjustmentResult, error)
	WithdrawSupplierCostAdjustment(ctx context.Context, command application.WithdrawSupplierCostAdjustmentCommand) (application.SupplierCostAdjustmentResult, error)
}

// SupplierCostAdjustmentReader 是查看口读的窄面。
type SupplierCostAdjustmentReader interface {
	ListSupplierCostAdjustments(ctx context.Context, tenant domain.TenantID, filter ports.SupplierCostAdjustmentFilter, limit int) ([]domain.SupplierCostAdjustment, error)
}

func (intake *OperatorDecisionIntake) IntakeSupplierCostAdjustment(ctx context.Context, request *http.Request) (application.RegisterSupplierCostAdjustmentCommand, error) {
	none := application.RegisterSupplierCostAdjustmentCommand{}
	var payload SupplierCostAdjustmentPayload
	operator, err := intake.followUpPayload(ctx, request, OperatorDecisionSupplierCostAdjustmentRegistration, &payload)
	if err != nil {
		return none, err
	}
	amount, err := minorFromWord("amountMinor", payload.AmountMinor)
	if err != nil {
		return none, err
	}
	var incurredAt time.Time
	if payload.IncurredAt != "" {
		if incurredAt, err = time.Parse(time.RFC3339Nano, payload.IncurredAt); err != nil {
			return none, fmt.Errorf("%w: incurredAt: %v", ErrMalformedRequest, err)
		}
	}
	return application.RegisterSupplierCostAdjustmentCommand{
		TenantID: operator.Tenant, Adjustment: payload.Adjustment, Supplier: payload.Supplier, Parcels: payload.Parcels,
		Declaration: payload.Declaration, IncurredAt: incurredAt,
		FeeItem: payload.FeeItem, Kind: payload.Kind, Basis: payload.Basis, Currency: payload.Currency, AmountMinor: amount,
		Original: payload.Original, EnteredBy: operatorEvidence(operator),
	}, nil
}

func (intake *OperatorDecisionIntake) IntakeSupplierCostAdjustmentWithdrawal(ctx context.Context, request *http.Request) (application.WithdrawSupplierCostAdjustmentCommand, error) {
	var payload SupplierCostAdjustmentWithdrawalPayload
	operator, err := intake.followUpPayload(ctx, request, OperatorDecisionSupplierCostAdjustmentRegistration, &payload)
	if err != nil {
		return application.WithdrawSupplierCostAdjustmentCommand{}, err
	}
	return application.WithdrawSupplierCostAdjustmentCommand{
		TenantID: operator.Tenant, Adjustment: payload.Adjustment, Reason: payload.Reason, WithdrawnBy: operatorEvidence(operator),
	}, nil
}

// supplierCostAdjustmentBody 是一笔调整成本的传输形。version 是账单行点名它时写的那个版本标识；撤下那三格在撤下之前缺席。
type supplierCostAdjustmentBody struct {
	Version          string   `json:"version"`
	Supplier         string   `json:"supplier"`
	Parcels          []string `json:"parcels"`
	Declaration      string   `json:"declaration,omitempty"`
	IncurredAt       string   `json:"incurredAt,omitempty"`
	FeeItem          string   `json:"feeItem"`
	Kind             string   `json:"kind"`
	Basis            string   `json:"basis"`
	Currency         string   `json:"currency"`
	AmountMinor      string   `json:"amountMinor"`
	Original         string   `json:"original"`
	EnteredBy        string   `json:"enteredBy"`
	RegisteredAt     string   `json:"registeredAt"`
	WithdrawalReason string   `json:"withdrawalReason,omitempty"`
	WithdrawnBy      string   `json:"withdrawnBy,omitempty"`
	WithdrawnAt      string   `json:"withdrawnAt,omitempty"`
}

func supplierCostAdjustmentBodyOf(adjustment domain.SupplierCostAdjustment) supplierCostAdjustmentBody {
	currency, amount := adjustment.Amount()
	parcels := make([]string, 0, len(adjustment.Parcels()))
	for _, parcel := range adjustment.Parcels() {
		parcels = append(parcels, parcel.String())
	}
	body := supplierCostAdjustmentBody{
		Version: adjustment.Version().String(), Supplier: adjustment.Supplier().String(), Parcels: parcels, Declaration: adjustment.Declaration(),
		FeeItem: adjustment.FeeItem().String(), Kind: adjustment.Kind().String(), Basis: adjustment.Basis(),
		Currency: currency.String(), AmountMinor: strconv.FormatInt(amount, 10), Original: adjustment.Original(),
		EnteredBy: adjustment.EnteredBy(), RegisteredAt: rfc3339(adjustment.RegisteredAt()),
	}
	if at := adjustment.IncurredAt(); !at.IsZero() {
		body.IncurredAt = rfc3339(at)
	}
	if withdrawal, withdrawn := adjustment.Withdrawal(); withdrawn {
		body.WithdrawalReason, body.WithdrawnBy, body.WithdrawnAt = withdrawal.Reason, withdrawal.WithdrawnBy, rfc3339(withdrawal.WithdrawnAt)
	}
	return body
}

type supplierCostAdjustmentResponse struct {
	Outcome    string                      `json:"outcome"`
	Refusal    string                      `json:"refusal,omitempty"`
	Adjustment *supplierCostAdjustmentBody `json:"adjustment,omitempty"`
}

type supplierCostAdjustmentsListResponse struct {
	Outcome string                       `json:"outcome"`
	Rows    []supplierCostAdjustmentBody `json:"rows"`
}

const (
	outcomeSupplierCostAdjustmentsListed = "SUPPLIER_COST_ADJUSTMENTS_LISTED"
	// supplierCostAdjustmentListLimit 是查看口一次交回的笔数：按登记时刻从新到旧；要看一件包裹、一家供应商或几个
	// 报关批次的全部就带 parcel、supplier、declaration 筛。
	supplierCostAdjustmentListLimit = 200
)

// writeSupplierCostAdjustmentAnswer 写登记与撤下的答复：落下了 201，其余 200。
func writeSupplierCostAdjustmentAnswer(response http.ResponseWriter, result application.SupplierCostAdjustmentResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := supplierCostAdjustmentResponse{Outcome: outcome, Refusal: result.Refusal()}
	if adjustment, present := result.Adjustment(); present {
		rendered := supplierCostAdjustmentBodyOf(adjustment)
		body.Adjustment = &rendered
	}
	status := http.StatusOK
	if result.Outcome() == application.SupplierCostAdjustmentRegistered || result.Outcome() == application.SupplierCostAdjustmentWithdrawnNow {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}

// NewRegisterSupplierCostAdjustmentEndpoint 交回登记口（POST /settlement-supplier-cost-adjustment-registrations）。
func NewRegisterSupplierCostAdjustmentEndpoint(intake SupplierCostAdjustmentIntake, adjuster SupplierCostAdjuster) http.Handler {
	return followUpEndpoint(intake.IntakeSupplierCostAdjustment, adjuster.RegisterSupplierCostAdjustment, writeSupplierCostAdjustmentAnswer)
}

// NewWithdrawSupplierCostAdjustmentEndpoint 交回撤下口（POST /settlement-supplier-cost-adjustment-withdrawals）。
func NewWithdrawSupplierCostAdjustmentEndpoint(intake SupplierCostAdjustmentIntake, adjuster SupplierCostAdjuster) http.Handler {
	return followUpEndpoint(intake.IntakeSupplierCostAdjustmentWithdrawal, adjuster.WithdrawSupplierCostAdjustment, writeSupplierCostAdjustmentAnswer)
}

// NewQuerySupplierCostAdjustmentsEndpoint 交回查看口（GET /settlement-supplier-cost-adjustments，可带 parcel、supplier 筛，
// declaration 可以给几个）。
func NewQuerySupplierCostAdjustmentsEndpoint(intake CatalogueQueryIntake, reader SupplierCostAdjustmentReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		conditions := request.URL.Query()
		filter := ports.SupplierCostAdjustmentFilter{Parcel: strings.TrimSpace(conditions.Get("parcel")), Supplier: strings.TrimSpace(conditions.Get("supplier"))}
		for _, given := range conditions["declaration"] {
			if declaration := strings.TrimSpace(given); declaration != "" {
				filter.Declarations = append(filter.Declarations, declaration)
			}
		}
		adjustments, err := reader.ListSupplierCostAdjustments(request.Context(), query.Scope.Tenant(), filter, supplierCostAdjustmentListLimit)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		rows := make([]supplierCostAdjustmentBody, 0, len(adjustments))
		for _, adjustment := range adjustments {
			rows = append(rows, supplierCostAdjustmentBodyOf(adjustment))
		}
		writeJSON(response, http.StatusOK, supplierCostAdjustmentsListResponse{Outcome: outcomeSupplierCostAdjustmentsListed, Rows: rows})
	})
}
