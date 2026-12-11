package main

import (
	"context"
	"errors"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchhttp"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchpg"
)

// buildEventDeliveriesHandlers 装事件投递两口：查阅挂主数据与运营查阅读，「重新投递」挂运营决定 ENVELOPE_REDELIVERY。重新投递
// 不判准入范围：它不形成新的生产事实，只让一份已经形成的事件再送一次（与登记口同一条理由，ADR-0100 决定四）。共享接入身份的
// 答复格译成 dispatchhttp 的格这一步放在组合根：platform 不得导入 accessidentity。
func buildEventDeliveriesHandlers(db *bentopg.DB, minter *accessidentity.OperatorMinter) (eventDeliveriesWiring, error) {
	if db == nil || minter == nil {
		return eventDeliveriesWiring{}, errors.New("event deliveries need a db and a minter")
	}
	store, err := dispatchpg.NewParkedDeliveries(db)
	if err != nil {
		return eventDeliveriesWiring{}, err
	}
	// 停放表的写口只在调用方的事务里写；每一次重新投递各自一笔，由这一层开。
	book, err := dispatch.TransactionalBook(store, db.Transactor())
	if err != nil {
		return eventDeliveriesWiring{}, err
	}
	authenticator := eventDeliveriesAuthenticator{minter: minter}
	list, err := dispatchhttp.NewListEndpoint(authenticator, book, systemClock{})
	if err != nil {
		return eventDeliveriesWiring{}, err
	}
	redelivery, err := dispatchhttp.NewRedeliveryEndpoint(authenticator, book, systemClock{})
	if err != nil {
		return eventDeliveriesWiring{}, err
	}
	return eventDeliveriesWiring{list: list, redelivery: redelivery}, nil
}

// eventDeliveriesAuthenticator 实现 dispatchhttp 的两种认证件：按各口的能力面铸操作者信封，租户只取自信封。
type eventDeliveriesAuthenticator struct {
	minter *accessidentity.OperatorMinter
}

var (
	_ dispatchhttp.ReadAuthenticator       = eventDeliveriesAuthenticator{}
	_ dispatchhttp.RedeliveryAuthenticator = eventDeliveriesAuthenticator{}
)

// AuthenticateOperationsRead 交回租户与客户可见范围：客户作用域的停放行照运单各读口的数据可见范围授予筛。
func (authenticator eventDeliveriesAuthenticator) AuthenticateOperationsRead(ctx context.Context, bearerToken string) (dispatchhttp.Presenter, error) {
	envelope, err := authenticator.minter.MintOperator(ctx, accessidentity.NewOperatorCredential(bearerToken),
		accessidentity.OperatorRequest{Face: accessidentity.CapabilityMasterDataAndOperationsRead})
	if err != nil {
		return dispatchhttp.Presenter{}, answerEventDeliveriesAuthentication(err)
	}
	return dispatchhttp.Presenter{Tenant: envelope.TenantID(), Customers: customerVisibilityOf(envelope)}, nil
}

func customerVisibilityOf(envelope accessidentity.OperatorEnvelope) dispatch.CustomerVisibility {
	all, accounts := envelope.CustomerVisibility()
	return dispatch.CustomerVisibility{All: all, Accounts: accounts}
}

// AuthenticateRedelivery 交回租户与请求人。请求人写成「OPERATOR/发行方#sub」：sub 只在它的发行方之内唯一（ADR-0100 决定二），
// 与登记口记操作证据的写法同形。
func (authenticator eventDeliveriesAuthenticator) AuthenticateRedelivery(ctx context.Context, bearerToken string) (dispatchhttp.Requester, error) {
	envelope, err := authenticator.minter.MintOperator(ctx, accessidentity.NewOperatorCredential(bearerToken),
		accessidentity.OperatorRequest{Face: accessidentity.CapabilityOperationDecision, DecisionKind: accessidentity.DecisionEnvelopeRedelivery})
	if err != nil {
		return dispatchhttp.Requester{}, answerEventDeliveriesAuthentication(err)
	}
	subject := envelope.Subject()
	return dispatchhttp.Requester{
		Tenant:    envelope.TenantID(),
		Customers: customerVisibilityOf(envelope),
		Operator:  "OPERATOR/" + subject.Issuer() + "#" + subject.Subject(),
	}, nil
}

func answerEventDeliveriesAuthentication(err error) error {
	switch {
	case errors.Is(err, accessidentity.ErrAccessChannelNotConfigured):
		return fmt.Errorf("%w: %w", dispatchhttp.ErrAccessChannelNotConfigured, err)
	case errors.Is(err, accessidentity.ErrCredentialRejected):
		return fmt.Errorf("%w: %w", dispatchhttp.ErrOperatorCredentialRejected, err)
	case errors.Is(err, accessidentity.ErrOperatorNotGranted):
		return fmt.Errorf("%w: %w", dispatchhttp.ErrOperatorNotGranted, err)
	case errors.Is(err, accessidentity.ErrCredentialVerifierUnavailable),
		errors.Is(err, accessidentity.ErrOperatorRegistryUnavailable):
		return fmt.Errorf("%w: %w", dispatchhttp.ErrIdentityDependencyUnavailable, err)
	}
	return err
}
