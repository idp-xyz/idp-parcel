package commercialhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 货主客户账户解析键（页面上叫「接单依据」）的在线口：登一版，与列出本租户登过的各版。键行由 parcel-shipment 持有（接受流据它
// 形成闭包解析键），翻译与落库在装配点交入的登记处，本包只认线格式与认证出的操作者。线格式是受控 CLI `register-resolution-key`
// 那一份去掉 tenantId；答复照它的三格：`SAVED` 登下了一版，`ALREADY_REGISTERED` 最新一版已经就是这一套，`CONTENT_CONFLICT`
// baseVersion 不是库里最新的一版（含给登过的账户又登第一版），没有写入。

// ResolutionKeyRegistration 是登记口译出的一版。结算三维与信用两维整节缺席即零值；「含则必填、不含则必缺」那几条由登记处判，
// 判不过的包成 ErrMalformedRequest 交回。
type ResolutionKeyRegistration struct {
	Tenant                 domain.TenantID
	CustomerAccountID      domain.CustomerAccountID
	Scope                  domain.CommercialScopeReference
	LegalEntity            domain.LegalEntityReference
	RequiredBases          []domain.CommercialObjectKind
	SettlementCounterparty domain.CounterpartyReference
	SettlementChargeScope  domain.ChargeScopeReference
	SettlementCurrency     domain.CurrencyCode
	CreditLevel            domain.AuthorityLevel
	CreditChargeType       domain.ChargeTypeReference
	// BaseVersion 是在哪一版上改的，0 是给账户登第一版；EffectiveFrom 是从什么时刻提交的委托起用，零值是从现在起。
	BaseVersion   int
	EffectiveFrom time.Time
	// RegisteredBy 只取认证结果，请求体里没有这一格。
	RegisteredBy domain.OperatorSubjectReference
}

// ResolutionKeyRecord 是一个账户登过的全部版本，新版在前。CurrentVersion 是此刻作数的那一版。
type ResolutionKeyRecord struct {
	CustomerAccountID string
	CurrentVersion    int
	Versions          []ResolutionKeyVersionRecord
}

// ResolutionKeyVersionRecord 是其中一版，各格原样是登记值；没登的维是空串。
type ResolutionKeyVersionRecord struct {
	Version int
	// EffectiveFrom 为零是第一版：从来都作数。
	EffectiveFrom          time.Time
	RegisteredAt           time.Time
	RegisteredBy           string
	Scope                  string
	LegalEntity            string
	RequiredBases          []string
	SettlementCounterparty string
	SettlementChargeScope  string
	SettlementCurrency     string
	CreditLevel            string
	CreditChargeType       string
}

type ResolutionKeyRegistrationIntake interface {
	IntakeResolutionKeyRegistration(ctx context.Context, request *http.Request) (ResolutionKeyRegistration, error)
}

var _ ResolutionKeyRegistrationIntake = (*OperatorRegistryIntake)(nil)

// ResolutionKeyRegistrar 交回落点名（SAVED / ALREADY_REGISTERED / CONTENT_CONFLICT）。
type ResolutionKeyRegistrar interface {
	RegisterResolutionKey(ctx context.Context, registration ResolutionKeyRegistration) (string, error)
}

type ResolutionKeyReader interface {
	ListResolutionKeys(ctx context.Context, tenant domain.TenantID) ([]ResolutionKeyRecord, error)
}

type resolutionKeyDocument struct {
	TenantID          json.RawMessage                  `json:"tenantId"`
	CustomerAccountID string                           `json:"customerAccountId"`
	Scope             string                           `json:"scope"`
	LegalEntity       string                           `json:"legalEntity"`
	RequiredBases     []string                         `json:"requiredBases"`
	Settlement        *resolutionKeySettlementDocument `json:"settlement,omitempty"`
	Credit            *resolutionKeyCreditDocument     `json:"credit,omitempty"`
	BaseVersion       int                              `json:"baseVersion,omitempty"`
	EffectiveFrom     time.Time                        `json:"effectiveFrom,omitzero"`
}

type resolutionKeySettlementDocument struct {
	Counterparty string `json:"counterparty"`
	ChargeScope  string `json:"chargeScope"`
	Currency     string `json:"currency"`
}

type resolutionKeyCreditDocument struct {
	Level      string `json:"level"`
	ChargeType string `json:"chargeType"`
}

func (intake *OperatorRegistryIntake) IntakeResolutionKeyRegistration(ctx context.Context, request *http.Request) (ResolutionKeyRegistration, error) {
	operator, document, err := authenticateOperatorAndDecode[resolutionKeyDocument](ctx, intake, request, func(document resolutionKeyDocument) []byte {
		return document.TenantID
	})
	if err != nil {
		return ResolutionKeyRegistration{}, err
	}
	registration, err := document.registration(operator.Tenant)
	registration.RegisteredBy = operator.Operator.Reference()
	return malformedUnless(registration, err)
}

// registration 逐格过构造门。给了结算或信用那一节却少一维在这里就拒，不折成缺席——那会让一次漏填变成一句「没要结算」。
func (document resolutionKeyDocument) registration(tenant domain.TenantID) (ResolutionKeyRegistration, error) {
	none := ResolutionKeyRegistration{}
	registration := ResolutionKeyRegistration{Tenant: tenant, BaseVersion: document.BaseVersion, EffectiveFrom: document.EffectiveFrom}
	var err error
	if registration.CustomerAccountID, err = domain.NewCustomerAccountID(document.CustomerAccountID); err != nil {
		return none, fmt.Errorf("customerAccountId: %w", err)
	}
	if registration.Scope, err = domain.NewCommercialScopeReference(document.Scope); err != nil {
		return none, fmt.Errorf("scope: %w", err)
	}
	if registration.LegalEntity, err = domain.NewLegalEntityReference(document.LegalEntity); err != nil {
		return none, fmt.Errorf("legalEntity: %w", err)
	}
	for _, name := range document.RequiredBases {
		kind, known := domain.CommercialObjectKindNamed(name)
		if !known {
			return none, fmt.Errorf("requiredBases: unknown commercial object kind %q", name)
		}
		registration.RequiredBases = append(registration.RequiredBases, kind)
	}
	if settlement := document.Settlement; settlement != nil {
		if registration.SettlementCounterparty, err = domain.NewCounterpartyReference(settlement.Counterparty); err != nil {
			return none, fmt.Errorf("settlement.counterparty: %w", err)
		}
		if registration.SettlementChargeScope, err = domain.NewChargeScopeReference(settlement.ChargeScope); err != nil {
			return none, fmt.Errorf("settlement.chargeScope: %w", err)
		}
		if registration.SettlementCurrency, err = domain.NewCatalogueCurrencyCode(settlement.Currency); err != nil {
			return none, fmt.Errorf("settlement.currency: %w", err)
		}
	}
	if credit := document.Credit; credit != nil {
		if registration.CreditLevel, err = domain.NewAuthorityLevel(credit.Level); err != nil {
			return none, fmt.Errorf("credit.level: %w", err)
		}
		if registration.CreditChargeType, err = domain.NewChargeTypeReference(credit.ChargeType); err != nil {
			return none, fmt.Errorf("credit.chargeType: %w", err)
		}
	}
	return registration, nil
}

func NewRegisterResolutionKeyEndpoint(intake ResolutionKeyRegistrationIntake, registrar ResolutionKeyRegistrar) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		registration, err := intake.IntakeResolutionKeyRegistration(request.Context(), request)
		if err != nil {
			writeRegistrationIntakeProblem(response, err)
			return
		}
		outcome, err := registrar.RegisterResolutionKey(request.Context(), registration)
		if errors.Is(err, ErrMalformedRequest) {
			writeProblemWithDetail(response, http.StatusBadRequest, codeMalformedRequest, malformedRequestDetail(err))
			return
		}
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeNamedOutcome(response, outcome, outcome == outcomeResolutionKeySaved)
	})
}

const (
	outcomeResolutionKeySaved   = "SAVED"
	outcomeResolutionKeysListed = "RESOLUTION_KEYS_LISTED"
)

func NewQueryResolutionKeysEndpoint(intake CommercialCatalogueIntake, reader ResolutionKeyReader) http.Handler {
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
		records, err := reader.ListResolutionKeys(request.Context(), query.Scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]resolutionKeyBody, 0, len(records))
		for _, record := range records {
			bodies = append(bodies, resolutionKeyBodyOf(record))
		}
		writeJSON(response, http.StatusOK, resolutionKeyListResponse{Outcome: outcomeResolutionKeysListed, Keys: bodies})
	})
}

type resolutionKeyListResponse struct {
	Outcome string              `json:"outcome"`
	Keys    []resolutionKeyBody `json:"keys"`
}

type resolutionKeyBody struct {
	CustomerAccountID string                     `json:"customerAccountId"`
	CurrentVersion    int                        `json:"currentVersion"`
	Versions          []resolutionKeyVersionBody `json:"versions"`
}

type resolutionKeyVersionBody struct {
	Version int `json:"version"`
	// EffectiveFrom 缺席是第一版：从来都作数。
	EffectiveFrom string                           `json:"effectiveFrom,omitempty"`
	RegisteredAt  string                           `json:"registeredAt"`
	RegisteredBy  string                           `json:"registeredBy,omitempty"`
	Scope         string                           `json:"scope"`
	LegalEntity   string                           `json:"legalEntity"`
	RequiredBases []string                         `json:"requiredBases"`
	Settlement    *resolutionKeySettlementDocument `json:"settlement,omitempty"`
	Credit        *resolutionKeyCreditDocument     `json:"credit,omitempty"`
}

func resolutionKeyBodyOf(record ResolutionKeyRecord) resolutionKeyBody {
	body := resolutionKeyBody{
		CustomerAccountID: record.CustomerAccountID,
		CurrentVersion:    record.CurrentVersion,
		Versions:          make([]resolutionKeyVersionBody, 0, len(record.Versions)),
	}
	for _, version := range record.Versions {
		body.Versions = append(body.Versions, resolutionKeyVersionBodyOf(version))
	}
	return body
}

func resolutionKeyVersionBodyOf(record ResolutionKeyVersionRecord) resolutionKeyVersionBody {
	body := resolutionKeyVersionBody{
		Version:       record.Version,
		RegisteredAt:  rfc3339(record.RegisteredAt),
		RegisteredBy:  record.RegisteredBy,
		Scope:         record.Scope,
		LegalEntity:   record.LegalEntity,
		RequiredBases: append([]string{}, record.RequiredBases...),
	}
	if !record.EffectiveFrom.IsZero() {
		body.EffectiveFrom = rfc3339(record.EffectiveFrom)
	}
	if record.SettlementCounterparty != "" {
		body.Settlement = &resolutionKeySettlementDocument{
			Counterparty: record.SettlementCounterparty,
			ChargeScope:  record.SettlementChargeScope,
			Currency:     record.SettlementCurrency,
		}
	}
	if record.CreditLevel != "" {
		body.Credit = &resolutionKeyCreditDocument{Level: record.CreditLevel, ChargeType: record.CreditChargeType}
	}
	return body
}
