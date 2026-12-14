package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// numberRefusal 说编号规则这一次为什么没出号。零值是出了号（或时区未配置、照常开立不带号）。
type numberRefusal uint8

const (
	numberNotRefused numberRefusal = iota
	// numberRefusedByCollision：编号规则撞号。
	numberRefusedByCollision
	// numberRefusedAsTooLong：规则带了责任法人，这个法人的代码太长，号超出长度上限。
	numberRefusedAsTooLong
)

// issueDocumentNumber 在开立事务里取一个单据号，译成单据上「号或无号原因」那一格（ADR-0355 决定三、七、八）。交回的
// numberRefusal 非零是编号规则这一次没出号：不落单，调用方照那一格答，开立事务必须回滚。交回错误时同样回滚。
//
// 时区未配置不是错误：单据照常开立、不带号，原因记在单据上，事后不补。对账单不走这里——它的单号是寻址键、非空，
// 落不到这一格（见 Publish）。
func issueDocumentNumber(
	ctx context.Context,
	numbers ports.DocumentNumberAssigner,
	request ports.DocumentNumberRequest,
) (domain.DocumentNumbering, numberRefusal, error) {
	assigned, err := numbers.AssignDocumentNumber(ctx, request)
	if err != nil {
		return domain.DocumentNumbering{}, numberNotRefused, err
	}
	switch assigned.Outcome {
	case ports.DocumentNumberAssigned:
		number, err := domain.NewDocumentNumber(assigned.Number)
		if err != nil {
			return domain.DocumentNumbering{}, numberNotRefused, err
		}
		numbering, err := domain.NumberedDocument(number)
		return numbering, numberNotRefused, err
	case ports.DocumentNumberTimeZoneUnconfigured:
		numbering, err := domain.UnnumberedDocument(domain.NumberingTimeZoneUnconfigured)
		return numbering, numberNotRefused, err
	case ports.DocumentNumberRuleCollision:
		return domain.DocumentNumbering{}, numberRefusedByCollision, nil
	case ports.DocumentNumberTooLong:
		return domain.DocumentNumbering{}, numberRefusedAsTooLong, nil
	default:
		return domain.DocumentNumbering{}, numberNotRefused, fmt.Errorf("settlement accounting: document numbering answered an unnamed outcome %d", assigned.Outcome)
	}
}
