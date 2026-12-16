package application

import (
	"context"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// ReceivedResultReader 按来源标识读回一份已接收的外部结果，ports.ExternalResultStore 天然满足。
type ReceivedResultReader interface {
	FindByKey(ctx context.Context, key ports.ExternalResultKey) (ports.ExternalResultRecord, bool, error)
}

// JudgeCustomsChargeOnResultHandler 在一份外部结果收下之后重判它那个申报单元的报关费。只有放行层会改变答案，其余各层入账不动；
// 放行的更正也是放行层的一份结果，照样走这里，重判时按此刻算数的读数答。
//
// 不在接收那一笔里内联：判报关费要问供应商协议，读不动时海关结果不该跟着收不下。
type JudgeCustomsChargeOnResultHandler struct {
	results ReceivedResultReader
	charge  CustomsChargeJudge
}

func NewJudgeCustomsChargeOnResultHandler(results ReceivedResultReader, charge CustomsChargeJudge) (*JudgeCustomsChargeOnResultHandler, error) {
	if results == nil || charge == nil {
		return nil, errors.New("customs compliance: judging the customs charge on a result needs the results and the judge")
	}
	return &JudgeCustomsChargeOnResultHandler{results: results, charge: charge}, nil
}

func (handler *JudgeCustomsChargeOnResultHandler) Handle(ctx context.Context, tenant domain.TenantID, source string) error {
	record, found, err := handler.results.FindByKey(ctx, ports.ExternalResultKey{TenantID: tenant, SourceID: source})
	if err != nil {
		return undecidedCharge("read the received result", err)
	}
	if !found {
		// 结果与信封同一笔落库，读不回只剩可见性滞后。
		return fmt.Errorf("%w: the received result %q is not visible yet", ErrCustomsChargeUndecided, source)
	}
	if record.Unattributable || record.Release == nil {
		return nil
	}
	unit, err := domain.NewDeclarationUnitID(record.Result.Scope().String())
	if err != nil {
		return fmt.Errorf("customs compliance: the release %q names no declaration unit: %w", source, err)
	}
	if _, _, err := handler.charge.Judge(ctx, tenant, unit); err != nil {
		return err
	}
	return nil
}
