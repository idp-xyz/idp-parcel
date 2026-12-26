package application

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 计价费用代码目录：代码只在这里定义，价卡、仓储计费方案与结算的费用项目映射都只从目录里选。各处另造代码的后果是同一件事
// 在不同卡上成了不同的码，映射要一个个追，名称也各写各的。

// RegisterChargeCodeOutcome 是目录登一版的答复。
type RegisterChargeCodeOutcome string

const (
	ChargeCodeRecorded        RegisterChargeCodeOutcome = "REGISTERED"
	ChargeCodeAlreadyRecorded RegisterChargeCodeOutcome = "ALREADY_REGISTERED"
	ChargeCodeNotAccepted     RegisterChargeCodeOutcome = "NOT_ACCEPTED"
	// ChargeCodeRevisedSince：照着的已不是最新一版，别人刚登过或刚改过名，没有动它。
	ChargeCodeRevisedSince RegisterChargeCodeOutcome = "CONFLICT"
)

// RegisterChargeCodeCommand 是一次登记：租户取自操作者信封，代码与名称取自表单。SeenRevision 是照着哪一版登的，没说的不核。
type RegisterChargeCodeCommand struct {
	Tenant       domain.TenantID
	Code         string
	Name         string
	SeenRevision *int
}

// RegisterChargeCodeResult 是登记结果。未受理时 Field 点名立不住的那一格（chargeCode、name 或 seenRevision）；
// 别人刚登过、刚改过时 Cause 是给人看的那一句。
type RegisterChargeCodeResult struct {
	Outcome RegisterChargeCodeOutcome
	Field   string
	Cause   string
}

type RegisterChargeCodeHandler struct {
	codes ports.ChargeCodeRegister
	clock ports.Clock
}

func NewRegisterChargeCodeHandler(codes ports.ChargeCodeRegister, clock ports.Clock) (*RegisterChargeCodeHandler, error) {
	if codes == nil || clock == nil {
		return nil, errors.New("parcel pricing: charge code registration needs the catalogue and a clock")
	}
	return &RegisterChargeCodeHandler{codes: codes, clock: clock}, nil
}

func (handler *RegisterChargeCodeHandler) Handle(ctx context.Context, command RegisterChargeCodeCommand) (RegisterChargeCodeResult, error) {
	if command.Tenant.String() == "" {
		return RegisterChargeCodeResult{Outcome: ChargeCodeNotAccepted}, nil
	}
	code, err := domain.NewChargeCode(command.Code)
	if err != nil {
		return RegisterChargeCodeResult{Outcome: ChargeCodeNotAccepted, Field: "chargeCode"}, nil
	}
	name, err := domain.NewChargeCodeName(command.Name)
	if err != nil {
		return RegisterChargeCodeResult{Outcome: ChargeCodeNotAccepted, Field: "name"}, nil
	}
	registration, err := domain.NewChargeCodeRegistration(code, name)
	if err != nil {
		return RegisterChargeCodeResult{Outcome: ChargeCodeNotAccepted, Field: "chargeCode"}, nil
	}
	if command.SeenRevision != nil {
		seen, err := domain.NewChargeCodeSeenRevision(*command.SeenRevision)
		if err != nil {
			return RegisterChargeCodeResult{Outcome: ChargeCodeNotAccepted, Field: "seenRevision"}, nil
		}
		registration = registration.Seeing(seen)
	}
	saved, err := handler.codes.SaveChargeCode(ctx, command.Tenant, registration, handler.clock.Now())
	if err != nil {
		return RegisterChargeCodeResult{}, fmt.Errorf("register charge code: %w", err)
	}
	switch saved {
	case ports.ChargeCodeRegistered:
		return RegisterChargeCodeResult{Outcome: ChargeCodeRecorded}, nil
	case ports.ChargeCodeReplayed:
		return RegisterChargeCodeResult{Outcome: ChargeCodeAlreadyRecorded}, nil
	case ports.ChargeCodeConflict:
		cause := fmt.Sprintf("%s 的名称刚有人改过；没有动它，关上再打开，照现在的改", code)
		if command.SeenRevision != nil && *command.SeenRevision == 0 {
			cause = fmt.Sprintf("%s 刚有人登了；没有动它", code)
		}
		return RegisterChargeCodeResult{Outcome: ChargeCodeRevisedSince, Cause: cause}, nil
	default:
		return RegisterChargeCodeResult{}, fmt.Errorf("register charge code: unexpected catalogue outcome %q", saved)
	}
}

// ChargeCodeListing 是目录页上的一行：登过的取最新一版；内置的码没登过时也列，名称取产品的叫法。
type ChargeCodeListing struct {
	Code         string
	Name         string
	Revision     int
	RegisteredAt time.Time
	BuiltIn      bool
	// InUse 是此刻用到这个码的在用价卡与仓储计费方案数：财务按它先给会出费用的码归类。
	InUse ports.ChargeCodeUsage
}

// builtInChargeCodeNames 是内置码随产品发布的叫法。租户照同一个码登一版就换成自己的名称。
var builtInChargeCodeNames = map[string]string{
	domain.MinimumChargeCode().String(): "最低收费",
	domain.MaximumChargeCode().String(): "最高收费",
}

type ListChargeCodesHandler struct {
	codes ports.ChargeCodeCatalogueRead
	usage ports.ChargeCodeUsageRead
	clock ports.Clock
}

func NewListChargeCodesHandler(codes ports.ChargeCodeCatalogueRead, usage ports.ChargeCodeUsageRead, clock ports.Clock) (*ListChargeCodesHandler, error) {
	if codes == nil || usage == nil || clock == nil {
		return nil, errors.New("parcel pricing: listing charge codes needs the catalogue, the usage read and a clock")
	}
	return &ListChargeCodesHandler{codes: codes, usage: usage, clock: clock}, nil
}

func (handler *ListChargeCodesHandler) Handle(ctx context.Context, tenant domain.TenantID) ([]ChargeCodeListing, error) {
	entries, err := handler.codes.ListChargeCodes(ctx, tenant)
	if err != nil {
		return nil, fmt.Errorf("list charge codes: %w", err)
	}
	usage, err := handler.usage.ChargeCodeUsage(ctx, tenant, handler.clock.Now())
	if err != nil {
		return nil, fmt.Errorf("list charge codes: %w", err)
	}
	listings := make([]ChargeCodeListing, 0, len(entries)+len(builtInChargeCodeNames))
	stored := map[string]struct{}{}
	for _, entry := range entries {
		stored[entry.Code] = struct{}{}
		listings = append(listings, ChargeCodeListing{
			Code: entry.Code, Name: entry.Name, Revision: entry.Revision, RegisteredAt: entry.RegisteredAt,
			BuiltIn: domain.IsBuiltInChargeCode(entry.Code), InUse: usage[entry.Code],
		})
	}
	for _, code := range domain.BuiltInChargeCodes() {
		if _, ok := stored[code.String()]; ok {
			continue
		}
		listings = append(listings, ChargeCodeListing{Code: code.String(), Name: builtInChargeCodeNames[code.String()], BuiltIn: true, InUse: usage[code.String()]})
	}
	sort.Slice(listings, func(i, j int) bool { return listings[i].Code < listings[j].Code })
	return listings, nil
}

// uncataloguedChargeCodes 交回 codes 里目录上没有的码，内置的不问。没装目录就不判，交回空——与启用币种那道门同一个办法：
// 生产装配与受控登记口都装。
func uncataloguedChargeCodes(ctx context.Context, catalogue ports.ChargeCodeCatalogue, tenant domain.TenantID, codes []string) ([]string, error) {
	if catalogue == nil {
		return nil, nil
	}
	asked := make([]string, 0, len(codes))
	for _, code := range codes {
		if !domain.IsBuiltInChargeCode(code) {
			asked = append(asked, code)
		}
	}
	if len(asked) == 0 {
		return nil, nil
	}
	return catalogue.UncataloguedChargeCodes(ctx, tenant, asked)
}
