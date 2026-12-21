package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// EvaluationChargeAmount 是一份评价里一条费用行的代码与金额，十进制文本，减收为负。同一个代码可以有几行。
type EvaluationChargeAmount struct {
	Code   string
	Amount string
}

// EvaluationChargeAmounts 按评价标识一次读许多份评价的费用行，运输计价与仓储计费的评价都读。没有费用行可读的评价不在答复里。
type EvaluationChargeAmounts interface {
	ChargeAmountsOf(ctx context.Context, tenant domain.TenantID, evaluations []string) (map[string][]EvaluationChargeAmount, error)
}
