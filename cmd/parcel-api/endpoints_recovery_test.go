package main

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	visibilityapplication "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	visibilitydomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

func init() {
	registerUnwired(recoveryWiring{desk: unwiredRecoveries{}, reader: unwiredRecoveries{}})
}

// 不接库的追偿：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredRecoveries struct{}

func (unwiredRecoveries) Open(context.Context, visibilityapplication.OpenRecoveryCommand) (visibilityapplication.RecoveryResult, error) {
	return visibilityapplication.RecoveryResult{}, errors.New("unwired")
}

func (unwiredRecoveries) SetDeadline(context.Context, visibilityapplication.SetRecoveryDeadlineCommand) (visibilityapplication.RecoveryResult, error) {
	return visibilityapplication.RecoveryResult{}, errors.New("unwired")
}

func (unwiredRecoveries) RecordAction(context.Context, visibilityapplication.RecordRecoveryActionCommand) (visibilityapplication.RecoveryResult, error) {
	return visibilityapplication.RecoveryResult{}, errors.New("unwired")
}

func (unwiredRecoveries) RecordResponse(context.Context, visibilityapplication.RecordRecoveryResponseCommand) (visibilityapplication.RecoveryResult, error) {
	return visibilityapplication.RecoveryResult{}, errors.New("unwired")
}

func (unwiredRecoveries) Close(context.Context, visibilityapplication.CloseRecoveryCommand) (visibilityapplication.RecoveryResult, error) {
	return visibilityapplication.RecoveryResult{}, errors.New("unwired")
}

func (unwiredRecoveries) Describe(
	context.Context, visibilitydomain.TenantID, customerscope.Visibility, visibilitydomain.RecoveryMatterID,
) (visibilityapplication.RecoveryDescription, bool, error) {
	return visibilityapplication.RecoveryDescription{}, false, errors.New("unwired")
}

func (unwiredRecoveries) Options(
	context.Context, visibilitydomain.TenantID, customerscope.Visibility, visibilitydomain.TrackedParcelReference, visibilitydomain.ClaimKindReference,
) (visibilityapplication.RecoveryOptions, bool, error) {
	return visibilityapplication.RecoveryOptions{}, false, errors.New("unwired")
}
