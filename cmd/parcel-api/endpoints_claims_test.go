package main

import (
	"context"
	"errors"

	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	visibilitydomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

func init() {
	registerUnwired(claimsWiring{
		claims: unwiredClaims{}, desk: unwiredClaimDesk{}, handling: unwiredClaimDesk{}, entryOptions: unwiredClaimDesk{},
		terms: unwiredClaimTerms{}, termRegistrar: unwiredClaimTerms{},
	})
}

// 不接库的索赔办理编排：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredClaimDesk struct{}

func unwiredClaimStep() (visibilityapp.HandleClaimResult, error) {
	return visibilityapp.HandleClaimResult{}, errors.New("unwired")
}

func (unwiredClaimDesk) RecordOnBehalf(context.Context, visibilityapp.RecordClaimOnBehalfCommand) (visibilityapp.HandleClaimResult, error) {
	return unwiredClaimStep()
}

func (unwiredClaimDesk) ScreenClaim(context.Context, visibilityapp.ScreenClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return unwiredClaimStep()
}

func (unwiredClaimDesk) RuleClaim(context.Context, visibilityapp.RuleClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return unwiredClaimStep()
}

func (unwiredClaimDesk) ExtendClaimSupplement(context.Context, visibilityapp.ExtendClaimSupplementCommand) (visibilityapp.HandleClaimResult, error) {
	return unwiredClaimStep()
}

func (unwiredClaimDesk) ConcludeClaim(context.Context, visibilityapp.ConcludeClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return unwiredClaimStep()
}

func (unwiredClaimDesk) ReviewClaim(context.Context, visibilityapp.ReviewClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return unwiredClaimStep()
}

func (unwiredClaimDesk) WithdrawClaim(context.Context, visibilityapp.WithdrawClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return unwiredClaimStep()
}

func (unwiredClaimDesk) DescribeClaim(context.Context, visibilitydomain.TenantID, visibilitydomain.ClaimReference) (visibilityapp.ClaimDescription, bool, error) {
	return visibilityapp.ClaimDescription{}, false, errors.New("unwired")
}

func (unwiredClaimDesk) Options(context.Context, visibilitydomain.TenantID, visibilitydomain.TrackedParcelReference) (visibilityapp.ClaimEntryOptions, bool, error) {
	return visibilityapp.ClaimEntryOptions{}, false, errors.New("unwired")
}

type unwiredClaimTerms struct{}

func (unwiredClaimTerms) ListTerms(context.Context, visibilitydomain.TenantID) ([]veports.ClaimTerm, error) {
	return nil, errors.New("unwired")
}

func (unwiredClaimTerms) Register(context.Context, visibilityapp.RegisterClaimTermCommand) (veports.ClaimTerm, veports.ClaimTermSaveOutcome, error) {
	return veports.ClaimTerm{}, "", errors.New("unwired")
}
