package settlementhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	// ErrCustomerObjectNotVisible：运营决定指名的账务对象不在册，或落在看不见的客户账户里。两种同答，不说是哪一种。
	ErrCustomerObjectNotVisible = errors.New("settlement accounting http: customer object is not visible")
	// ErrEveryCustomerRequired：记账凭证按责任法人把各家客户合编，切不开，要看得见全部客户才看得、办得。
	ErrEveryCustomerRequired = errors.New("settlement accounting http: every customer must be visible")

	errCustomerObjectsNotWired = errors.New("settlement accounting http: customer object view is not wired")
)

const (
	codeCustomerObjectNotVisible = "CUSTOMER_OBJECT_NOT_VISIBLE"
	codeEveryCustomerRequired    = "EVERY_CUSTOMER_REQUIRED"
)

// WithCustomerObjects 交回带上账务对象归属读口的同一只 Intake：指名客户一侧对象的各口装它。没装的，只看得见一部分客户的人一律
// 办不成，不放行。
func (intake *OperatorDecisionIntake) WithCustomerObjects(customers ports.CustomerObjectView) *OperatorDecisionIntake {
	if intake == nil {
		return nil
	}
	equipped := *intake
	equipped.customers = customers
	return &equipped
}

// WithCustomerObjects 同 OperatorDecisionIntake 的那一只：续办点名一件包裹的计费要它。
func (intake *OperatorRegistryIntake) WithCustomerObjects(customers ports.CustomerObjectView) *OperatorRegistryIntake {
	if intake == nil {
		return nil
	}
	equipped := *intake
	equipped.customers = customers
	return &equipped
}

func named(kind ports.CustomerObjectKind, reference string) ports.CustomerObject {
	return ports.CustomerObject{Kind: kind, Reference: strings.TrimSpace(reference)}
}

func proposed(kind ports.CustomerObjectKind, reference string) ports.CustomerObject {
	return ports.CustomerObject{Kind: kind, Reference: strings.TrimSpace(reference), Proposed: true}
}

// requireVisible 要求指名的对象全落在操作者看得见的客户账户里。看得见全部客户的不问，照旧由编排答它自己的那一格。
func (intake *OperatorDecisionIntake) requireVisible(ctx context.Context, operator OperatorIdentity, objects ...ports.CustomerObject) error {
	return requireVisible(ctx, intake.customers, operator.Tenant, operator.Customers, objects)
}

func requireVisible(ctx context.Context, view ports.CustomerObjectView, tenant domain.TenantID, customers domain.CustomerVisibility, objects []ports.CustomerObject) error {
	if customers.All() {
		return nil
	}
	if view == nil {
		return errCustomerObjectsNotWired
	}
	visible, err := view.CustomerObjectsVisible(ctx, tenant, customers, objects)
	if err != nil {
		return err
	}
	if !visible {
		return ErrCustomerObjectNotVisible
	}
	return nil
}

// intakeEveryCustomerQuery 是切不开客户的那几个读口的 Intake：看不全客户的答拒绝，不答一张空表——空表会被读成还没有凭证。
func intakeEveryCustomerQuery(response http.ResponseWriter, request *http.Request, intake CatalogueQueryIntake) (CatalogueQuery, bool) {
	query, ok := intakeCatalogueQuery(response, request, intake)
	if ok && !query.Scope.Customers().All() {
		writeCatalogueIntakeProblem(response, ErrEveryCustomerRequired)
		return CatalogueQuery{}, false
	}
	return query, ok
}
