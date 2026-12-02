package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	tfinbox "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/inbox"
	tfparcelshipment "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/parcelshipment"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapplication "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// adoptIssuedCredentialsOnLabelBeatConsumer 装「面单交易的一拍 → 把渠道给那件包裹签发的号登成外部承运凭证」这一路。
// 凭证的首登与改变适用关系走的是人工登记口后面的同一只编排，登记册也是同一本；号与适用状态向 parcel-shipment 的关联册
// 读面问。消费门开的那一笔事务包住整件事：凭证落库与 inbox 记账同生同灭。
func adoptIssuedCredentialsOnLabelBeatConsumer(db *bentopg.DB, inboxStore *inbox.Store, clock systemClock) (dispatch.Consumer, error) {
	identifiers, err := pspostgres.NewExternalIdentifiers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: external identifiers for issued credentials: %w", err)
	}
	issued, err := tfparcelshipment.NewIssuedCredentialSource(identifiers)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: issued credential source: %w", err)
	}
	credentials, err := tfpostgres.NewExternalCarrierCredentials(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: credential registry for issued credentials: %w", err)
	}
	registrar := tfapplication.NewRegisterExternalCarrierCredentialHandler(tfapplication.RegisterExternalCarrierCredentialDeps{
		Credentials: credentials, Clock: clock,
	})
	adoption, err := tfapplication.NewAdoptIssuedCarrierCredentialsHandler(tfapplication.AdoptIssuedCarrierCredentialsDeps{
		Issued: issued, Registrar: registrar,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: issued credential adoption: %w", err)
	}
	processing, err := tfparcelshipment.NewAdoptIssuedCredentialsOnLabelBeat(adoption)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: issued credential adoption on label beat: %w", err)
	}
	consumer, err := tfinbox.NewLabelTransactionBeatConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: issued credential consumer: %w", err)
	}
	return consumer, nil
}

// issuedCredentialUndecidedSentinels 只给「面单交易的一拍 → 登外部承运凭证」这一路。
//
// 不在名单里：号在凭证登记册上已经指着另一个对象（tfapplication.ErrIssuedCredentialIdentifiesAnotherObject）。重投不会变，
// 要人来看是哪一边错了，保持 dispatch.publish_failed 让它响亮。号或落定时刻过不了凭证的领域门的入账，不是错误。
var issuedCredentialUndecidedSentinels = []error{
	tfapplication.ErrIssuedCredentialAdoptionUndecided,
}
