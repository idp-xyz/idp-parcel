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

// 货主客户账户解析键的在线口：登记一行，与列出本租户登过的各行。键行由 parcel-shipment 持有（接受流据它形成闭包解析键），
// 翻译与落库在装配点交入的登记处，本包只认线格式与认证出的租户。线格式是受控 CLI `register-resolution-key` 那一份去掉
// tenantId；答复照它的三格：`SAVED` 新登，`ALREADY_REGISTERED` 同内容重放，`CONTENT_CONFLICT` 这个账户已登了另一套——
// 一行登下就不改，换范围、法人、锚点或必需依据要另作决定。

// ResolutionKeyRegistration 是登记口译出的一行。结算三维与信用两维整节缺席即零值；「含则必填、不含则必缺」那几条由登记处判，
// 判不过的包成 ErrMalformedRequest 交回。
type ResolutionKeyRegistration struct {
	Tenant                 domain.TenantID
	CustomerAccountID      domain.CustomerAccountID
	Scope                  domain.CommercialScopeReference
	LegalEntity            domain.LegalEntityReference
	AnchorPolicy           domain.AnchorPolicyVersion
	AnchorAt               time.Time
	RequiredBases          []domain.CommercialObjectKind
	SettlementCounterparty domain.CounterpartyReference
	SettlementChargeScope  domain.ChargeScopeReference
	SettlementCurrency     domain.CurrencyCode
	CreditLevel            domain.AuthorityLevel
	CreditChargeType       domain.ChargeTypeReference
}

// ResolutionKeyRecord 是列表的一行，各格原样是登记值；没登的维是空串。
type ResolutionKeyRecord struct {
	CustomerAccountID      string
	Scope                  string
	LegalEntity            string
	AnchorPolicy           string
	AnchorAt               time.Time
	RequiredBases          []string
	SettlementCounterparty string
	SettlementChargeScope  string
	SettlementCurrency     string
	CreditLevel            string
	CreditChargeType       string
	RegisteredAt           time.Time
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
	AnchorPolicy      string                           `json:"anchorPolicyVersion"`
	AnchorAt          time.Time                        `json:"anchorAt"`
	RequiredBases     []string                         `json:"requiredBases"`
	Settlement        *resolutionKeySettlementDocument `json:"settlement,omitempty"`
	Credit            *resolutionKeyCreditDocument     `json:"credit,omitempty"`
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
	tenant, document, err := authenticateAndDecode[resolutionKeyDocument](ctx, intake, request, func(document resolutionKeyDocument) []byte {
		return document.TenantID
	})
	if err != nil {
		return ResolutionKeyRegistration{}, err
	}
	return malformedUnless(document.registration(tenant))
}

// registration 逐格过构造门。给了结算或信用那一节却少一维在这里就拒，不折成缺席——那会让一次漏填变成一句「没要结算」。
func (document resolutionKeyDocument) registration(tenant domain.TenantID) (ResolutionKeyRegistration, error) {
	none := ResolutionKeyRegistration{}
	registration := ResolutionKeyRegistration{Tenant: tenant, AnchorAt: document.AnchorAt}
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
	if registration.AnchorPolicy, err = domain.NewAnchorPolicyVersion(document.AnchorPolicy); err != nil {
		return none, fmt.Errorf("anchorPolicyVersion: %w", err)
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
	CustomerAccountID string                           `json:"customerAccountId"`
	Scope             string                           `json:"scope"`
	LegalEntity       string                           `json:"legalEntity"`
	AnchorPolicy      string                           `json:"anchorPolicyVersion"`
	AnchorAt          string                           `json:"anchorAt"`
	RequiredBases     []string                         `json:"requiredBases"`
	Settlement        *resolutionKeySettlementDocument `json:"settlement,omitempty"`
	Credit            *resolutionKeyCreditDocument     `json:"credit,omitempty"`
	RegisteredAt      string                           `json:"registeredAt"`
}

func resolutionKeyBodyOf(record ResolutionKeyRecord) resolutionKeyBody {
	body := resolutionKeyBody{
		CustomerAccountID: record.CustomerAccountID,
		Scope:             record.Scope,
		LegalEntity:       record.LegalEntity,
		AnchorPolicy:      record.AnchorPolicy,
		AnchorAt:          rfc3339(record.AnchorAt),
		RequiredBases:     append([]string{}, record.RequiredBases...),
		RegisteredAt:      rfc3339(record.RegisteredAt),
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
