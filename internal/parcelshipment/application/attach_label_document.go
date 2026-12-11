package application

import (
	"context"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件把一份面单文件的本体与它在交易上的载荷记录接成一步：先经存放口落本体、算摘要、拿定位符，再经 06 编排
// 追加记录。两段同一事务（事务壳由组合根套）：只落本体是一份没人指着的文件，只落记录是一个指向空处的定位符。
//
// 两条来路走同一步：操作员从渠道门户下载后上传的带录入人与原件（dox/decisions.md「产品形态」的手工路），渠道
// 连接器交来的两格为空。记录本身不分来路——读面上那份件是什么、覆盖谁、本体拿不拿得到，与它怎么来的无关。

// AttachLabelDocumentCommand 是带本体的追加：记录那几格同 AppendLabelDocumentCommand，少摘要与定位符（本步算出），
// 多本体与媒体类型。Entry 两格为空即连接器来路。
type AttachLabelDocumentCommand struct {
	Tenant         domain.TenantID
	TransactionID  domain.LabelTransactionID
	Role           domain.LabelDocumentRole
	Format         domain.LabelDocumentFormat
	MediaType      string
	Granularity    domain.LabelDocumentGranularity
	CoveredParcels []domain.DeclaredParcelID
	Body           []byte
	ObservedAt     time.Time
	Entry          ManualLabelEntry
}

// AttachLabelDocumentDeps：存放口、06 编排、时钟（存放时刻是我方动作，自己铸）。
type AttachLabelDocumentDeps struct {
	Documents ports.LabelDocumentStore
	Steps     *LabelTransactionHandler
	Clock     ports.Clock
}

type AttachLabelDocumentHandler struct {
	deps AttachLabelDocumentDeps
}

func NewAttachLabelDocumentHandler(deps AttachLabelDocumentDeps) (*AttachLabelDocumentHandler, error) {
	switch {
	case deps.Documents == nil:
		return nil, fmt.Errorf("%w: label document store", ErrNilDependency)
	case deps.Steps == nil:
		return nil, fmt.Errorf("%w: label transaction handler", ErrNilDependency)
	case deps.Clock == nil:
		return nil, fmt.Errorf("%w: clock", ErrNilDependency)
	}
	return &AttachLabelDocumentHandler{deps: deps}, nil
}

// Attach 先问交易在不在、这一步此刻收不收，再落本体、再追加记录。先问是为了不让一份被拒的追加在存放口留下一个
// 孤本——存放口撞键不报错，回滚靠事务壳，但`状态不允许`与`输入未受理`是答案不是 error，壳不会为它们回滚。
func (handler *AttachLabelDocumentHandler) Attach(
	ctx context.Context,
	command AttachLabelDocumentCommand,
) (LabelTransactionResult, error) {
	manual := strings.TrimSpace(command.Entry.EnteredBy) != "" || strings.TrimSpace(command.Entry.Original) != ""
	if manual && (strings.TrimSpace(command.Entry.EnteredBy) == "" || strings.TrimSpace(command.Entry.Original) == "") {
		return labelTransactionNotAccepted("人工录入时录入人与所凭原件要一起记下", "original"), nil
	}
	if len(command.Body) == 0 || strings.TrimSpace(command.MediaType) == "" {
		return labelTransactionNotAccepted("没带面单文件内容，或没写媒体类型", ""), nil
	}
	digest, err := domain.DigestLabelDocumentBody(command.Body)
	if err != nil {
		return labelTransactionNotAccepted("面单文件内容立不起来", ""), nil
	}
	// 试追加一次不落库：用算好的摘要、空定位符过一遍聚合的构造门与状态门。拒了就按那一格答，本体不存。
	// 仓储取 06 编排手里那一只而不另收一口：另收就可能接成两张表，这里读到「在」而追加那一步读到「不在」。
	transaction, found, err := handler.deps.Steps.deps.Transactions.FindByID(ctx, command.Tenant, command.TransactionID)
	if err != nil {
		return LabelTransactionResult{}, fmt.Errorf("attach label document: %w", err)
	}
	if !found {
		return labelTransactionNotAccepted("册上没有这笔面单交易："+command.TransactionID.String(), "transaction"), nil
	}
	if _, err := transaction.AppendLabelDocument(handler.spec(command, digest, domain.LabelDocumentLocator{})); err != nil {
		return handler.deps.Steps.refuse("attach label document", err, &transaction)
	}

	stored, err := handler.deps.Documents.StoreLabelDocument(ctx, command.Tenant, ports.LabelDocumentBody{
		Format:    command.Format,
		MediaType: strings.TrimSpace(command.MediaType),
		Bytes:     command.Body,
	}, ports.LabelDocumentProvenance{
		EnteredBy: strings.TrimSpace(command.Entry.EnteredBy),
		Original:  strings.TrimSpace(command.Entry.Original),
		StoredAt:  handler.deps.Clock.Now(),
	})
	if err != nil {
		return LabelTransactionResult{}, fmt.Errorf("attach label document: %w", err)
	}
	return handler.deps.Steps.AppendLabelDocument(ctx, AppendLabelDocumentCommand{
		Tenant:         command.Tenant,
		TransactionID:  command.TransactionID,
		Role:           command.Role,
		Format:         command.Format,
		Granularity:    command.Granularity,
		CoveredParcels: command.CoveredParcels,
		Digest:         stored.Digest,
		Locator:        stored.Locator,
		ObservedAt:     command.ObservedAt,
	})
}

func (handler *AttachLabelDocumentHandler) spec(command AttachLabelDocumentCommand, digest domain.LabelDocumentDigest, locator domain.LabelDocumentLocator) domain.RecordLabelDocumentSpec {
	return domain.RecordLabelDocumentSpec{
		Role:           command.Role,
		Format:         command.Format,
		Granularity:    command.Granularity,
		CoveredParcels: command.CoveredParcels,
		Digest:         digest,
		Locator:        locator,
		ObservedAt:     command.ObservedAt,
	}
}
