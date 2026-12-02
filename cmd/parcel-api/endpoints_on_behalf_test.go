package main

import (
	"context"
	"errors"

	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

func init() {
	registerUnwired(onBehalfWiring{
		submission: unwiredOnBehalfSubmission{}, supplement: unwiredOnBehalfSupplement{},
		withdrawal: unwiredOnBehalfWithdrawal{}, cancellation: unwiredOnBehalfCancellation{},
	})
}

// 不接库的代录编排：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredOnBehalfSubmission struct{}

func (unwiredOnBehalfSubmission) Handle(context.Context, shipmentapp.SubmitShipmentRequestCommand, psports.OnBehalfRecord) (shipmentapp.SubmitShipmentRequestResult, error) {
	return shipmentapp.SubmitShipmentRequestResult{}, errors.New("unwired")
}

type unwiredOnBehalfSupplement struct{}

func (unwiredOnBehalfSupplement) Handle(context.Context, shipmentapp.FormNewSubmissionVersionCommand, psports.OnBehalfRecord) (shipmentapp.FormNewSubmissionVersionResult, error) {
	return shipmentapp.FormNewSubmissionVersionResult{}, errors.New("unwired")
}

type unwiredOnBehalfWithdrawal struct{}

func (unwiredOnBehalfWithdrawal) Handle(context.Context, shipmentapp.WithdrawShipmentRequestCommand, psports.OnBehalfRecord) (shipmentapp.WithdrawShipmentRequestResult, error) {
	return shipmentapp.WithdrawShipmentRequestResult{}, errors.New("unwired")
}

type unwiredOnBehalfCancellation struct{}

func (unwiredOnBehalfCancellation) Handle(context.Context, shipmentapp.CancelParcelCommand, psports.OnBehalfRecord) (shipmentapp.CancelParcelResult, error) {
	return shipmentapp.CancelParcelResult{}, errors.New("unwired")
}
