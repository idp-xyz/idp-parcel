package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// onBehalfBatch 是客服代登记的索赔共用的批次引用。批次本是客户自己的一次提交；代登记一次一项，没有客户的批次号可抄，也不假装有。
const onBehalfBatch = "ON-BEHALF"

// RecordClaimOnBehalfCommand 是客服替客户登记一项索赔。客户与包裹的关系由系统查，不收自报；SubmittedAt 是客户提出的时间——首次索赔
// 期限按它核，不按登记的时刻：客户按时发来邮件、客服隔两天才录，不能算客户超期。Original 是证明那个时间的原件编号或存档引用，必备。
// Entry 由页面为这一次登记生成，重发同一份答原项。
type RecordClaimOnBehalfCommand struct {
	TenantID    domain.TenantID
	Entry       domain.ClaimItemID
	Parcel      domain.TrackedParcelReference
	Contract    domain.ContractScopeReference
	Kind        domain.ClaimKindReference
	Applicant   domain.ApplicantReference
	SubmittedAt time.Time
	Original    string
	Operator    string
	Customers   CustomerSight
}

type ClaimEntryDeps struct {
	Claims    *HandleClaimHandler
	Accounts  ports.ParcelCustomerAccountView
	Contracts ports.ClaimContractOwnership
	Catalogue ports.ClaimEntryCatalogue
}

// ClaimEntryHandler 办客服代登记：先交出这件包裹能怎么登（Options），再登记（RecordOnBehalf）。
type ClaimEntryHandler struct {
	deps ClaimEntryDeps
}

func NewClaimEntryHandler(deps ClaimEntryDeps) (*ClaimEntryHandler, error) {
	if deps.Claims == nil || deps.Accounts == nil || deps.Contracts == nil || deps.Catalogue == nil {
		return nil, errors.New("visibility exception application: claim entry needs the claim handler, the customer account view, the contract ownership view and the entry catalogue")
	}
	return &ClaimEntryHandler{deps: deps}, nil
}

// RecordOnBehalf 登记一项。登进来的与客户经接口提交的是同一种索赔项，往下走同一条审核：代登记不替客户跳过任何一关。
func (handler *ClaimEntryHandler) RecordOnBehalf(ctx context.Context, command RecordClaimOnBehalfCommand) (HandleClaimResult, error) {
	refused := func(reason HandleClaimNotAcceptedReason) (HandleClaimResult, error) {
		return HandleClaimResult{outcome: HandleClaimNotAccepted, notAcceptedReason: reason}, nil
	}
	if !present(command.Original) || !present(command.Operator) {
		return refused(ClaimBasisMissing)
	}
	now := handler.deps.Claims.deps.Clock.Now()
	if command.SubmittedAt.After(now) {
		return refused(ClaimSubmittedInFuture)
	}
	customer, attributed, err := handler.customerOf(ctx, command.TenantID, command.Parcel)
	if err != nil {
		return HandleClaimResult{}, err
	}
	if !attributed || !command.Customers.sees(customer) {
		return refused(ClaimParcelNotAttributed)
	}
	owned, err := handler.deps.Contracts.ContractBelongsToCustomer(ctx, command.TenantID, customer, command.Contract)
	if err != nil {
		return HandleClaimResult{}, fmt.Errorf("record claim on behalf: contract ownership: %w", err)
	}
	if !owned {
		return refused(ClaimContractNotOfCustomer)
	}
	batch, err := domain.NewClaimBatchReference(onBehalfBatch)
	if err != nil {
		return HandleClaimResult{}, err
	}
	target, err := domain.NewRequestScopeReference(command.Parcel.String())
	if err != nil {
		return HandleClaimResult{}, err
	}
	result, err := handler.deps.Claims.ReceiveClaim(ctx, ReceiveClaimCommand{
		TenantID:    command.TenantID,
		Batch:       batch,
		Item:        command.Entry,
		Customer:    customer,
		Applicant:   command.Applicant,
		Contract:    command.Contract,
		Target:      target,
		Kind:        command.Kind,
		SubmittedAt: command.SubmittedAt.UTC().Truncate(time.Microsecond),
	})
	if err != nil || result.outcome != ClaimReceived {
		return result, err
	}
	if err := handler.deps.Claims.note(ctx, command.TenantID, result.claim, domain.ClaimHandlingRecord{
		Action:     domain.ClaimRecordedOnBehalf,
		Note:       command.Original,
		RecordedBy: command.Operator,
		RecordedAt: now,
	}); err != nil {
		return HandleClaimResult{}, err
	}
	return result, nil
}

// customerOf 问这件包裹当前属于哪个客户。认不出唯一一个（没有已接受的委托，或不止一份）都答没有；依赖调不通与引用译不成原样上抛。
func (handler *ClaimEntryHandler) customerOf(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
) (domain.CustomerAccountReference, bool, error) {
	customer, attributed, err := handler.deps.Accounts.FindCustomerAccount(ctx, tenant, parcel)
	if errors.Is(err, ports.ErrAmbiguousCustomerAccount) {
		return domain.CustomerAccountReference{}, false, nil
	}
	if err != nil {
		return domain.CustomerAccountReference{}, false, fmt.Errorf("claim entry: customer of parcel: %w", err)
	}
	return customer, attributed, nil
}

// ClaimEntryOptions 是一件包裹登记索赔时能选的：它的客户、那个客户名下登记了的合同责任范围与各保哪些类型、授权名单上的申请人。
type ClaimEntryOptions struct {
	Customer domain.CustomerAccountReference
	Scopes   []ports.ClaimScopeOption
	// ApplicantsRegistered 为假即这个客户的授权名单还没登记。那时照样登得进索赔，审核时由人核实申请人。
	ApplicantsRegistered bool
	Applicants           []string
}

// Options 的第二个返回值为假即这件包裹认不出属于哪个客户。
func (handler *ClaimEntryHandler) Options(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
) (ClaimEntryOptions, bool, error) {
	customer, attributed, err := handler.customerOf(ctx, tenant, parcel)
	if err != nil || !attributed {
		return ClaimEntryOptions{}, false, err
	}
	options := ClaimEntryOptions{Customer: customer}
	if options.Scopes, err = handler.deps.Catalogue.ClaimScopesOf(ctx, tenant, customer); err != nil {
		return ClaimEntryOptions{}, false, err
	}
	if options.Applicants, options.ApplicantsRegistered, err = handler.deps.Catalogue.AuthorizedApplicantsOf(ctx, tenant, customer); err != nil {
		return ClaimEntryOptions{}, false, err
	}
	return options, true, nil
}

// RegisterClaimTermCommand 登记或改名一种索赔类型、索赔材料。Ref 为空即新登，代码由系统生成。
type RegisterClaimTermCommand struct {
	TenantID domain.TenantID
	Kind     ports.ClaimTermKind
	Ref      string
	Name     string
}

// ClaimTermHandler 是租户索赔类型与索赔材料目录的登记用例。
type ClaimTermHandler struct {
	terms ports.ClaimTerms
	refs  ports.ClaimTermRefFactory
	clock ports.Clock
}

func NewClaimTermHandler(terms ports.ClaimTerms, refs ports.ClaimTermRefFactory, clock ports.Clock) (*ClaimTermHandler, error) {
	if terms == nil || refs == nil || clock == nil {
		return nil, errors.New("visibility exception application: claim terms need a register, a reference factory and a clock")
	}
	return &ClaimTermHandler{terms: terms, refs: refs, clock: clock}, nil
}

// Register 交回落下的那个词与结果。新登时名称已在册答已登记、带回原来的代码，重发同一份不会多出一个。
func (handler *ClaimTermHandler) Register(ctx context.Context, command RegisterClaimTermCommand) (ports.ClaimTerm, ports.ClaimTermSaveOutcome, error) {
	term := ports.ClaimTerm{Kind: command.Kind, Ref: strings.TrimSpace(command.Ref), Name: strings.TrimSpace(command.Name)}
	if term.Ref == "" {
		existing, found, err := handler.terms.FindByName(ctx, command.TenantID, term.Kind, term.Name)
		if err != nil {
			return ports.ClaimTerm{}, "", err
		}
		if found {
			return existing, ports.ClaimTermAlreadyRegistered, nil
		}
		if term.Ref, err = handler.refs.NextClaimTermRef(ctx); err != nil {
			return ports.ClaimTerm{}, "", fmt.Errorf("register claim term: %w", err)
		}
	} else {
		listed, err := handler.terms.ListTerms(ctx, command.TenantID)
		if err != nil {
			return ports.ClaimTerm{}, "", err
		}
		known := false
		for _, candidate := range listed {
			known = known || (candidate.Kind == term.Kind && candidate.Ref == term.Ref)
		}
		if !known {
			return ports.ClaimTerm{}, ports.ClaimTermNotFound, nil
		}
	}
	outcome, err := handler.terms.Save(ctx, command.TenantID, term, handler.clock.Now())
	return term, outcome, err
}
