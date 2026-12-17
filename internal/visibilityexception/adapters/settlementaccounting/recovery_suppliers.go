// Package settlementaccounting 是 visibility-exception 对 settlement-accounting 的消费侧适配器（ADR-0025：只有本包可以同时导入
// 两个上下文；适配器只翻译不判断）。
package settlementaccounting

import (
	"context"
	"errors"
	"fmt"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// ErrUntranslatableAnswer 表示结算那一侧收不下本侧的身份。它是编程错误，不是业务答案。
var ErrUntranslatableAnswer = errors.New("visibility exception settlementaccounting adapter: untranslatable answer")

// RecoverySuppliers 实现 veports.RecoverySupplierView。结算那边按收费发生项认出经手的各家，这里只要谁、凭哪一版协议、在哪个责任
// 法人名下、什么时候做的；收了多少钱留在结算。
type RecoverySuppliers struct {
	suppliers saports.ParcelSupplierView
}

func NewRecoverySuppliers(suppliers saports.ParcelSupplierView) (*RecoverySuppliers, error) {
	if suppliers == nil {
		return nil, fmt.Errorf("visibility exception settlementaccounting adapter: parcel supplier view is nil")
	}
	return &RecoverySuppliers{suppliers: suppliers}, nil
}

var _ veports.RecoverySupplierView = (*RecoverySuppliers)(nil)

func (view *RecoverySuppliers) SuppliersOfParcel(
	ctx context.Context,
	tenant vedomain.TenantID,
	parcel vedomain.TrackedParcelReference,
) ([]veports.RecoverySupplier, error) {
	settlementTenant, err := sadomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	reference, err := sadomain.NewParcelReference(parcel.String())
	if err != nil {
		return nil, fmt.Errorf("%w: parcel: %v", ErrUntranslatableAnswer, err)
	}
	found, err := view.suppliers.SuppliersOfParcel(ctx, settlementTenant, reference)
	if err != nil {
		return nil, fmt.Errorf("suppliers of parcel: %w", err)
	}
	suppliers := make([]veports.RecoverySupplier, 0, len(found))
	for _, row := range found {
		supplier := veports.RecoverySupplier{Supplier: row.Supplier, Agreement: row.Agreement, LegalEntity: row.LegalEntity}
		for _, service := range row.Services {
			supplier.Services = append(supplier.Services, veports.RecoverySupplierService{Scope: service.Scope, At: service.At})
		}
		suppliers = append(suppliers, supplier)
	}
	return suppliers, nil
}
