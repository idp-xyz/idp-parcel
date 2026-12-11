package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件是渠道交接清单（domain.LabelManifest）的写侧编排：建立、标成已发往渠道、标结果不确定、记结果。它不发起渠道调用——发往
// 渠道在 DispatchLabelManifestHandler，这里只管清单自己的状态与「哪些面单进得了清单」。
//
// 手工路与连接器路走同一组步：人在渠道门户办完之后照回执录入结果，或连接器按渠道的答复记结果，落的是同一格。区别只在
// 结果上带不带录入人与原件。
//
// 本编排不持 Transactor：每一步的事务由组合根的壳开。建立那一步里「核面单、查占用、插入」要在同一笔里。

// LabelManifestOutcome 是清单一步的结果代数，按调用方的恢复动作分格。
type LabelManifestOutcome uint8

const (
	LabelManifestOutcomeInvalid LabelManifestOutcome = iota
	// LabelManifestApplied：这一步落下了。
	LabelManifestApplied
	// LabelManifestAlreadyApplied：同一标识的清单已经建过，原样读回。
	LabelManifestAlreadyApplied
	// LabelManifestNotAccepted：输入立不起来，Refusal() 说哪一格。改输入重来。
	LabelManifestNotAccepted
	// LabelManifestNotFound：没有这张清单。
	LabelManifestNotFound
	// LabelManifestStepNotAdmitted：清单此刻的状态不收这一步。
	LabelManifestStepNotAdmitted
	// LabelManifestWriteConflict：读回之后别人先走了一步。重读再来。
	LabelManifestWriteConflict
)

func (outcome LabelManifestOutcome) String() string {
	switch outcome {
	case LabelManifestApplied:
		return "APPLIED"
	case LabelManifestAlreadyApplied:
		return "ALREADY_APPLIED"
	case LabelManifestNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case LabelManifestNotFound:
		return "MANIFEST_NOT_FOUND"
	case LabelManifestStepNotAdmitted:
		return "STATE_NOT_ADMITTED"
	case LabelManifestWriteConflict:
		return "WRITE_CONFLICT"
	default:
		return ""
	}
}

// LabelManifestResult 交回落在哪一格、清单此刻的样子（在场时）与未受理的原因。
type LabelManifestResult struct {
	outcome  LabelManifestOutcome
	manifest domain.LabelManifest
	present  bool
	refusal  string
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

func (result LabelManifestResult) Outcome() LabelManifestOutcome { return result.outcome }

// Manifest 在`未受理`、`没有这张清单`与建立时撞键这几格缺席。
func (result LabelManifestResult) Manifest() (domain.LabelManifest, bool) {
	return result.manifest, result.present
}

// Refusal 只在`未受理`时非空。
func (result LabelManifestResult) Refusal() string { return result.refusal }

// NotAcceptedCause 只在`未受理`时非空：一句中文说哪一格不成立。
func (result LabelManifestResult) NotAcceptedCause() string { return result.cause }

// NotAcceptedField 只在`未受理`且错在单独一格时非空：请求里那一格的名字。
func (result LabelManifestResult) NotAcceptedField() string { return result.field }

// LabelManifestLabel 指名清单上的一张面单：哪一笔面单交易里的哪一件。面单号不由调用方给，从交易上读。
type LabelManifestLabel struct {
	Transaction domain.LabelTransactionID
	Parcel      domain.DeclaredParcelID
}

// EstablishLabelManifestCommand 是建立一张清单的输入。
type EstablishLabelManifestCommand struct {
	Tenant          domain.TenantID
	ID              domain.LabelManifestID
	ChannelAccount  domain.ChannelAccountReference
	Labels          []LabelManifestLabel
	HandoverDate    string
	EntryPostalCode string
	Origin          domain.LabelManifestOrigin
}

// LabelManifestStepCommand 指名一张清单，给不带内容的步（发往渠道、结果不确定）用。
type LabelManifestStepCommand struct {
	Tenant domain.TenantID
	ID     domain.LabelManifestID
}

// LabelManifestDocumentUpload 是随结果交来的清单文件。
type LabelManifestDocumentUpload struct {
	Format    domain.LabelDocumentFormat
	MediaType string
	Body      []byte
}

// RecordLabelManifestResultCommand 记渠道对一张清单的结果。Accepted 为真带渠道给的清单号，文件可缺；为假带原因。
// Entry 的 EnteredBy 与 Original 在人照回执录入时必带，连接器来的都空。
type RecordLabelManifestResultCommand struct {
	Tenant           domain.TenantID
	ID               domain.LabelManifestID
	Accepted         bool
	ChannelReference string
	Reason           string
	Document         *LabelManifestDocumentUpload
	ObservedAt       time.Time
	Entry            ManualLabelEntry
}

type LabelManifestDeps struct {
	Manifests    ports.LabelManifestRepository
	Transactions ports.LabelTransactionRepository
	Documents    ports.LabelDocumentStore
	Clock        ports.Clock
}

type LabelManifestHandler struct {
	deps LabelManifestDeps
}

func NewLabelManifestHandler(deps LabelManifestDeps) (*LabelManifestHandler, error) {
	switch {
	case deps.Manifests == nil:
		return nil, fmt.Errorf("%w: label manifest repository", ErrNilDependency)
	case deps.Transactions == nil:
		return nil, fmt.Errorf("%w: label transaction repository", ErrNilDependency)
	case deps.Documents == nil:
		return nil, fmt.Errorf("%w: label document store", ErrNilDependency)
	case deps.Clock == nil:
		return nil, fmt.Errorf("%w: clock", ErrNilDependency)
	}
	return &LabelManifestHandler{deps: deps}, nil
}

// Establish 建立一张清单。每张面单都要过：那笔交易在、属清单指名的渠道账号、那一件在交易上有受理的面单号、没有被渠道
// 作废也没有被换单替代；各笔交易的渠道服务方是同一个；这张面单没有列在另一张没被拒绝的清单上。哪一道没过，Refusal
// 点名那一张。先取渠道账号的锁再查：占用是查出来的，不是库约束。
func (handler *LabelManifestHandler) Establish(ctx context.Context, command EstablishLabelManifestCommand) (LabelManifestResult, error) {
	if err := handler.deps.Manifests.LockChannelAccount(ctx, command.Tenant, command.ChannelAccount); err != nil {
		return LabelManifestResult{}, fmt.Errorf("establish label manifest: %w", err)
	}
	existing, found, err := handler.deps.Manifests.FindByID(ctx, command.Tenant, command.ID)
	if err != nil {
		return LabelManifestResult{}, fmt.Errorf("establish label manifest: %w", err)
	}
	if found {
		return LabelManifestResult{outcome: LabelManifestAlreadyApplied, manifest: existing, present: true}, nil
	}
	if len(command.Labels) == 0 {
		return refuseLabelManifest("a manifest lists at least one label", "清单里至少要列一张面单", "labels"), nil
	}

	transactions := map[domain.LabelTransactionID]domain.LabelTransaction{}
	var provider domain.ChannelServiceProviderReference
	entries := make([]domain.LabelManifestEntry, 0, len(command.Labels))
	for _, label := range command.Labels {
		transaction, loaded := transactions[label.Transaction]
		if !loaded {
			transaction, found, err = handler.deps.Transactions.FindByID(ctx, command.Tenant, label.Transaction)
			if err != nil {
				return LabelManifestResult{}, fmt.Errorf("establish label manifest: %w", err)
			}
			if !found {
				return refuseLabelManifest(fmt.Sprintf("label transaction %s does not exist", label.Transaction), fmt.Sprintf("册上没有面单交易 %s", label.Transaction), "labels"), nil
			}
			transactions[label.Transaction] = transaction
		}
		if transaction.ChannelAccount() != command.ChannelAccount {
			return refuseLabelManifest(fmt.Sprintf("label transaction %s belongs to another channel account", label.Transaction), fmt.Sprintf("面单交易 %s 不属于这个渠道账号", label.Transaction), "labels"), nil
		}
		if provider.String() == "" {
			provider = transaction.ServiceProvider()
		} else if transaction.ServiceProvider() != provider {
			return refuseLabelManifest(fmt.Sprintf("label transaction %s was bought from another channel service provider", label.Transaction), fmt.Sprintf("面单交易 %s 是向另一家渠道服务方买的：一张清单只收同一家的面单", label.Transaction), "labels"), nil
		}
		identifier, accepted := acceptedLabelIdentifier(transaction, label.Parcel)
		if !accepted {
			return refuseLabelManifest(fmt.Sprintf("parcel %s has no accepted label on transaction %s", label.Parcel, label.Transaction), fmt.Sprintf("包裹 %s 在面单交易 %s 上还没有买到的面单", label.Parcel, label.Transaction), "labels"), nil
		}
		if channelVoidRecorded(transaction, label.Parcel) {
			return refuseLabelManifest(fmt.Sprintf("the label of parcel %s on transaction %s was voided at the channel", label.Parcel, label.Transaction), fmt.Sprintf("包裹 %s 在面单交易 %s 上的面单已在渠道作废", label.Parcel, label.Transaction), "labels"), nil
		}
		if labelReplaced(transaction, label.Parcel) {
			return refuseLabelManifest(fmt.Sprintf("the label of parcel %s on transaction %s was replaced by another label", label.Parcel, label.Transaction), fmt.Sprintf("包裹 %s 在面单交易 %s 上的面单已被换单替代", label.Parcel, label.Transaction), "labels"), nil
		}
		number, err := domain.NewChannelParcelIdentifier(identifier)
		if err != nil {
			return refuseLabelManifest(fmt.Sprintf("parcel %s on transaction %s: %v", label.Parcel, label.Transaction, err), fmt.Sprintf("包裹 %s 在面单交易 %s 上的面单号立不起来", label.Parcel, label.Transaction), "labels"), nil
		}
		entry, err := domain.NewLabelManifestEntry(label.Transaction, label.Parcel, number)
		if err != nil {
			return refuseLabelManifest(err.Error(), "清单上的一张面单要有面单交易、包裹与渠道给的面单号", "labels"), nil
		}
		entries = append(entries, entry)
	}

	manifest, err := domain.EstablishLabelManifest(domain.EstablishLabelManifestSpec{
		Tenant: command.Tenant, ID: command.ID, ChannelAccount: command.ChannelAccount, ServiceProvider: provider,
		Entries: entries, HandoverDate: command.HandoverDate, EntryPostalCode: command.EntryPostalCode, Origin: command.Origin,
		EstablishedAt: handler.deps.Clock.Now(),
	})
	if err != nil {
		return refuseLabelManifest(err.Error(), "清单立不起来：至少列一张面单，同一件包裹、同一个面单号不重复列，交接日期写成 YYYY-MM-DD", ""), nil
	}
	occupied, err := handler.deps.Manifests.ListOccupied(ctx, command.Tenant, entries)
	if err != nil {
		return LabelManifestResult{}, fmt.Errorf("establish label manifest: %w", err)
	}
	if len(occupied) > 0 {
		first := occupied[0]
		return refuseLabelManifest(fmt.Sprintf("parcel %s of transaction %s is already listed on manifest %s", first.Parcel, first.Transaction, first.Manifest), fmt.Sprintf("包裹 %s（面单交易 %s）已经列在清单 %s 上", first.Parcel, first.Transaction, first.Manifest), "labels"), nil
	}
	inserted, err := handler.deps.Manifests.Insert(ctx, manifest)
	if err != nil {
		return LabelManifestResult{}, fmt.Errorf("establish label manifest: %w", err)
	}
	if !inserted {
		return LabelManifestResult{outcome: LabelManifestWriteConflict}, nil
	}
	return LabelManifestResult{outcome: LabelManifestApplied, manifest: manifest, present: true}, nil
}

// SubmitToChannel 把清单标成已发往渠道。
func (handler *LabelManifestHandler) SubmitToChannel(ctx context.Context, command LabelManifestStepCommand) (LabelManifestResult, error) {
	return handler.step(ctx, command.Tenant, command.ID, func(manifest domain.LabelManifest) (domain.LabelManifest, error) {
		return manifest.SubmitToChannel(handler.deps.Clock.Now())
	})
}

// MarkResultUncertain 把已发往渠道的清单标成结果不确定。
func (handler *LabelManifestHandler) MarkResultUncertain(ctx context.Context, command LabelManifestStepCommand) (LabelManifestResult, error) {
	return handler.step(ctx, command.Tenant, command.ID, func(manifest domain.LabelManifest) (domain.LabelManifest, error) {
		return manifest.MarkResultUncertain()
	})
}

// RecordResult 记渠道的结果。带文件的先落本体再记摘要，两样同一笔；清单此刻不收这一步时文件不存——先用不带文件的
// 结果过一遍聚合的门，拒了就按那一格答。
func (handler *LabelManifestHandler) RecordResult(ctx context.Context, command RecordLabelManifestResultCommand) (LabelManifestResult, error) {
	enteredBy, original := strings.TrimSpace(command.Entry.EnteredBy), strings.TrimSpace(command.Entry.Original)
	if (enteredBy == "") != (original == "") {
		return refuseLabelManifest("the operator and the original evidence are recorded together", "录入人与所凭原件要一起记下", "original"), nil
	}
	if command.ObservedAt.IsZero() {
		return refuseLabelManifest("the time the result was observed is required", "没填看到结果的时间", "observedAt"), nil
	}
	if !command.Accepted {
		if command.Document != nil {
			return refuseLabelManifest("a rejected manifest has no document", "被拒的清单不带清单文件", "document"), nil
		}
		return handler.step(ctx, command.Tenant, command.ID, func(manifest domain.LabelManifest) (domain.LabelManifest, error) {
			return manifest.Reject(command.Reason, enteredBy, original, command.ObservedAt)
		})
	}
	reference, err := domain.NewLabelManifestChannelReference(strings.TrimSpace(command.ChannelReference))
	if err != nil {
		return refuseLabelManifest("an accepted manifest carries the channel's reference", "受理的清单要带渠道给的清单号", "channelReference"), nil
	}
	settlement := domain.LabelManifestSettlement{Reference: reference, EnteredBy: enteredBy, Original: original, SettledAt: command.ObservedAt}
	if command.Document != nil && (len(command.Document.Body) == 0 || strings.TrimSpace(command.Document.MediaType) == "" || command.Document.Format.String() == "") {
		return refuseLabelManifest("a document needs its format, media type and body", "清单文件要有格式、媒体类型与内容", "document"), nil
	}
	return handler.step(ctx, command.Tenant, command.ID, func(manifest domain.LabelManifest) (domain.LabelManifest, error) {
		accepted, err := manifest.Accept(settlement)
		if err != nil || command.Document == nil {
			return accepted, err
		}
		stored, err := handler.deps.Documents.StoreLabelDocument(ctx, command.Tenant, ports.LabelDocumentBody{
			Format: command.Document.Format, MediaType: strings.TrimSpace(command.Document.MediaType), Bytes: command.Document.Body,
		}, ports.LabelDocumentProvenance{EnteredBy: enteredBy, Original: original, StoredAt: handler.deps.Clock.Now()})
		if err != nil {
			return domain.LabelManifest{}, fmt.Errorf("%w: %w", errLabelManifestDocumentNotStored, err)
		}
		settlement.DocumentDigest, settlement.DocumentFormat = stored.Digest, command.Document.Format
		return manifest.Accept(settlement)
	})
}

// errLabelManifestDocumentNotStored 把「文件没存下」与聚合的拒绝分开：前者是依赖故障，原样上抛让事务壳回滚。
var errLabelManifestDocumentNotStored = errors.New("parcel shipment: label manifest document was not stored")

// step 读回清单、走一步、按读回时的状态保存。聚合拒了这一步按格答，不是 error。
func (handler *LabelManifestHandler) step(
	ctx context.Context,
	tenant domain.TenantID,
	id domain.LabelManifestID,
	advance func(domain.LabelManifest) (domain.LabelManifest, error),
) (LabelManifestResult, error) {
	manifest, found, err := handler.deps.Manifests.FindByID(ctx, tenant, id)
	if err != nil {
		return LabelManifestResult{}, fmt.Errorf("label manifest step: %w", err)
	}
	if !found {
		return LabelManifestResult{outcome: LabelManifestNotFound}, nil
	}
	advanced, err := advance(manifest)
	switch {
	case errors.Is(err, errLabelManifestDocumentNotStored):
		return LabelManifestResult{}, err
	case errors.Is(err, domain.ErrLabelManifestStepNotAdmitted):
		return LabelManifestResult{outcome: LabelManifestStepNotAdmitted, manifest: manifest, present: true}, nil
	case err != nil:
		return refuseLabelManifest(err.Error(), "这一步立不起来：结果、时间与清单文件要彼此相符", ""), nil
	}
	saved, err := handler.deps.Manifests.Save(ctx, advanced, manifest.State())
	if err != nil {
		return LabelManifestResult{}, fmt.Errorf("label manifest step: %w", err)
	}
	if !saved {
		return LabelManifestResult{outcome: LabelManifestWriteConflict, manifest: manifest, present: true}, nil
	}
	return LabelManifestResult{outcome: LabelManifestApplied, manifest: advanced, present: true}, nil
}

// labelReplaced 报告这件包裹在这笔交易上的面单是否已被一条`替代`后续动作覆盖：指名了它，或那条动作是整笔范围。被替代
// 的面单号不再标识这件包裹，交给渠道的该是替代它的那一张。渠道退款不算——退款不等于号作废。
func labelReplaced(transaction domain.LabelTransaction, parcel domain.DeclaredParcelID) bool {
	for _, action := range transaction.FollowUpActions() {
		if action.Kind() != domain.ChannelReplacementAction {
			continue
		}
		parcels := action.Parcels()
		if len(parcels) == 0 {
			return true
		}
		for _, covered := range parcels {
			if covered == parcel {
				return true
			}
		}
	}
	return false
}

// refuseLabelManifest 交回`未受理`：reason 是既有的英文原话（refusal 一格照旧），cause 是说给录入的人的那一句，field 是错在单独一格时
// 请求里那一格的名字。
func refuseLabelManifest(reason, cause, field string) LabelManifestResult {
	return LabelManifestResult{outcome: LabelManifestNotAccepted, refusal: reason, cause: cause, field: field}
}
