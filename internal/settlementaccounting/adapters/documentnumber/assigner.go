// Package documentnumber 把编号组件的取号编排接到本上下文的消费侧端口 ports.DocumentNumberAssigner 上（ADR-0025；
// ADR-0355 决定四）。只翻译，不判断：编号组件的取到号、单据编号时区未配置、编号规则撞号逐格落到端口的同名格，取号与
// 判撞的规则都在编号组件那一处。
package documentnumber

import (
	"context"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Issuer 是本适配器对编号组件的最小依赖，*docnumber.Assigner 满足它。
type Issuer interface {
	Assign(ctx context.Context, request docnumber.IssueRequest) (docnumber.Assignment, error)
}

// Assigner 实现 ports.DocumentNumberAssigner。
type Assigner struct {
	issuer   Issuer
	accounts ports.SettlementAccountByIDView
}

var _ ports.DocumentNumberAssigner = (*Assigner)(nil)

// NewAssigner 装配结算的取号适配器。accounts 用来按结算账户读责任法人，须与开立事务接在同一个库上：应付归入的账户
// 可能就是同一笔事务里刚建的。
func NewAssigner(issuer Issuer, accounts ports.SettlementAccountByIDView) (*Assigner, error) {
	if issuer == nil || accounts == nil {
		return nil, errors.New("settlement documentnumber: assigner needs the document numbering issuer and the settlement accounts")
	}
	return &Assigner{issuer: issuer, accounts: accounts}, nil
}

// AssignDocumentNumber 在调用方的开立事务里取号。编号组件交回错误照原样上抛：事务外、密钥被撤、序列写不进都是要回滚
// 开立事务的故障，不译成业务答案。
func (assigner *Assigner) AssignDocumentNumber(
	ctx context.Context,
	request ports.DocumentNumberRequest,
) (ports.DocumentNumberAssignment, error) {
	// 账户不在册时法人留空、不在这里拦：规则没把法人写进号里，这张单照常取号；写了，编号组件会因交不出取值而失败。
	legalEntity := ""
	account, found, err := assigner.accounts.FindByID(ctx, request.Tenant, request.Account)
	if err != nil {
		return ports.DocumentNumberAssignment{}, fmt.Errorf("settlement documentnumber: read settlement account %s: %w", request.Account, err)
	}
	if found {
		legalEntity = account.Key().LegalEntity().String()
	}
	assigned, err := assigner.issuer.Assign(ctx, docnumber.IssueRequest{
		Tenant:         request.Tenant.String(),
		Type:           request.Type,
		IssuerTimeZone: request.IssuerTimeZone,
		Context:        map[docnumber.ContextToken]string{docnumber.ContextLegalEntity: legalEntity},
		IsUsed:         request.IsUsed,
	})
	if err != nil {
		return ports.DocumentNumberAssignment{}, err
	}
	switch assigned.Outcome {
	case docnumber.NumberAssigned:
		return ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberAssigned, Number: assigned.Number}, nil
	case docnumber.NumberingTimeZoneNotConfigured:
		return ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberTimeZoneUnconfigured}, nil
	case docnumber.NumberingRuleCollision:
		return ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberRuleCollision}, nil
	case docnumber.NumberTooLong:
		return ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberTooLong}, nil
	}
	// 编号组件将来多出一格，这里不悄悄落到哪一格上：响亮报错，由改它的人给新格定落点（ADR-0025 全函数翻译）。
	return ports.DocumentNumberAssignment{}, fmt.Errorf("settlement documentnumber: unknown assignment outcome %q", assigned.Outcome)
}
