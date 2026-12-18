package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 计价费用代码目录的登记：charge-code 把一个代码与它的名称登进目录，与在线口 /pricing-charge-code-registrations 同一个用例。
// 价卡与仓储计费方案只收目录里有的码，所以种子要在灌卡之前先登用到的码。
const kindChargeCode = "charge-code"

// chargeCodeRegistrar 把目录登记用例收窄成本工具消费的形状，测试用替身顶上。
type chargeCodeRegistrar interface {
	Handle(ctx context.Context, command application.RegisterChargeCodeCommand) (application.RegisterChargeCodeResult, error)
}

var _ chargeCodeRegistrar = (*application.RegisterChargeCodeHandler)(nil)

// chargeCodeDocument 是登记文档的线格式：在线载荷多一格 tenant。
type chargeCodeDocument struct {
	Tenant     string `json:"tenant"`
	ChargeCode string `json:"chargeCode"`
	Name       string `json:"name"`
}

func parseChargeCodeDocument(raw []byte) (application.RegisterChargeCodeCommand, error) {
	var document chargeCodeDocument
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&document); err != nil {
		return application.RegisterChargeCodeCommand{}, fmt.Errorf("代码文档不是合法 JSON 或带了未知键：%w", err)
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return application.RegisterChargeCodeCommand{}, fmt.Errorf("代码文档有尾随内容")
	}
	tenant, err := domain.NewTenantID(document.Tenant)
	if err != nil {
		return application.RegisterChargeCodeCommand{}, fmt.Errorf("代码文档 tenant：%w", err)
	}
	return application.RegisterChargeCodeCommand{Tenant: tenant, Code: document.ChargeCode, Name: document.Name}, nil
}

func executeChargeCode(ctx context.Context, raw []byte, registrar chargeCodeRegistrar, transactor bentoapp.Transactor) (string, int) {
	command, err := parseChargeCodeDocument(raw)
	if err != nil {
		return fmt.Sprintf("%s: %v", kindChargeCode, err), exitUsage
	}
	var result application.RegisterChargeCodeResult
	err = transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var handleErr error
		result, handleErr = registrar.Handle(txCtx, command)
		return handleErr
	})
	if err != nil {
		return fmt.Sprintf("%s: 未决：%v", kindChargeCode, err), exitUndecided
	}
	switch result.Outcome {
	case application.ChargeCodeRecorded, application.ChargeCodeAlreadyRecorded:
		return kindChargeCode + ": " + string(result.Outcome), exitRegistered
	case application.ChargeCodeNotAccepted:
		return fmt.Sprintf("%s: %s（%s）", kindChargeCode, result.Outcome, result.Field), exitUsage
	default:
		return kindChargeCode + ": " + string(result.Outcome), exitUndecided
	}
}
