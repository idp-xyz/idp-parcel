package shipmenthttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 面单交易查阅端点（票 admin-skeleton-closure-batch/08，ADR-0084 决定七）。
//
// 本端点只有读。面单交易的写入方是渠道适配器，渠道墙未降前不存在；查阅面收命令等于让读口
// 长出第二种「处置」语义。关闭/重开决定同理——那是授权业务角色形成的追加式决定，另册另票。

// LabelTransactionQuery 是一次已授权的面单这一族的查阅：读作用域与页大小，两样都由接入面按渠道契约裁决，不采信调用方
// 自报。面单交易、渠道交接清单与面单文件三个读口按作用域里的客户可见范围按件切（ADR-0385）；渠道端点与择优取数登记是
// 租户这一层的配置，只取作用域的租户。
//
// 面单交易没有账户维可分：覆盖包裹可以跨委托，一笔交易合法地属于多个客户账户（ADR-0084 决定七）。所以收窄落在件上，不落在
// 交易上——一笔交易里有看得见的件才列出来，列出来的只有看得见的那些件。
type LabelTransactionQuery struct {
	Scope domain.ShipmentReadScope
	Limit int
}

// LabelTransactionQueryIntake 把一次已认证的运营查阅请求翻译成查询。
//
// 它是接口而非解析代码，理由同本包其余 Intake：作用域整组只能来自认证与授权结果（操作者渠道 ADR-0100，真实现是
// OperatorOperationsReadIntake），采信自报租户会穿透 ADR-0003 的隔离边界。本包不带任何采信实现，包括「开发用」的
// 采信头部版本。
type LabelTransactionQueryIntake interface {
	IntakeLabelTransactionQuery(ctx context.Context, request *http.Request) (LabelTransactionQuery, error)
}

type LabelTransactionsReader interface {
	ListLabelTransactions(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.LabelTransactionRecord], error)
}

// 编译期锁缝：读口形状与端口保持一致——本适配器不新造查询语义。
var _ LabelTransactionsReader = ports.LabelTransactionViews(nil)

// 业务结果的封闭集合。空册仍是 LABEL_TRANSACTIONS_LISTED：渠道墙未降前登记零行是设计，
// 「读取入口已配置、登记册为空」与「尚未实现」必须在答复上分得开——后者根本走不到这里，
// 它答的是 403 + ACCESS_CHANNEL_NOT_CONFIGURED。
const outcomeLabelTransactionsListed = "LABEL_TRANSACTIONS_LISTED"

// continuedAttemptBasisRegisterAndCurrentFinal 是「继续尝试判断」这一列的派生依据代码。
//
// 它随每次答复交出，为的是让页头能如实说明这一列是**派生**的：按 CONTEXT「只由有效的关闭、
// 重开决定及当前有效终局结果派生」，由该包裹的`面单继续尝试决定`登记册与当前有效终局现算，
// 不是存下来的状态。同一格「开放」有两种来源——没有人作过决定、关过又重开——判断值本身
// 分不开（取值沿用 CONTEXT「面单继续尝试」生命周期的词，另加一格就是新造领域语言），区别由每行的
// continuedAttemptDecided 另外交代。
const continuedAttemptBasisRegisterAndCurrentFinal = "DERIVED_FROM_DECISION_REGISTER_AND_CURRENT_FINAL"

// NewQueryLabelTransactionsEndpoint 交回面单交易查阅的 HTTP 入口（GET /label-transactions）。
// 行粒度是交易 × 包裹：一笔交易覆盖几件包裹就摊几行，摊开在读侧完成（决定七）。
//
// 查询参数（after、sort、transactionResult 与 q）按 ports.LabelTransactionPages 解码（ADR-0144 决定六），在 Intake 之后
// （writePageQueryProblem 头注）；翻页按交易翻，page 数的是交易（声明头注）。
func NewQueryLabelTransactionsEndpoint(
	intake LabelTransactionQueryIntake,
	reader LabelTransactionsReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeLabelTransactionQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		pageQuery, err := ports.LabelTransactionPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}

		page, err := reader.ListLabelTransactions(request.Context(), query.Scope, query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}

		rows := make([]labelTransactionRowBody, 0, len(page.Rows))
		for _, record := range page.Rows {
			rows = append(rows, labelTransactionRowsOf(record)...)
		}
		writeJSON(response, http.StatusOK, labelTransactionsListResponse{
			Outcome:               outcomeLabelTransactionsListed,
			ContinuedAttemptBasis: continuedAttemptBasisRegisterAndCurrentFinal,
			Rows:                  rows,
			Page:                  page.Page(query.Limit),
		})
	})
}

type labelTransactionsListResponse struct {
	Outcome               string                    `json:"outcome"`
	ContinuedAttemptBasis string                    `json:"continuedAttemptBasis"`
	Rows                  []labelTransactionRowBody `json:"rows"`
	Page                  cataloguepage.Page        `json:"page"`
}

// labelTransactionRowBody 是「交易 × 包裹」一行的传输形。
//
// hasParcelResult 与 parcelAccepted 分列，不合成一个三值字符串：JSON 里一个 false 的
// accepted 读起来就是「未受理」，而结果未回时那是假话——与 CONTEXT 禁止的「结果不确定按
// 失败处理」是同一个错，只是错在传输这一层。
type labelTransactionRowBody struct {
	TransactionID          string `json:"transactionId"`
	ParcelID               string `json:"parcelId"`
	ChannelAccount         string `json:"channelAccount"`
	AccountHolder          string `json:"accountHolder"`
	ChannelServicer        string `json:"channelServicer"`
	SettlementCounterparty string `json:"settlementCounterparty"`
	Contract               string `json:"contract"`
	Rate                   string `json:"rate"`
	ResponsibilityBasis    string `json:"responsibilityBasis"`
	TransactionResult      string `json:"transactionResult"`
	Finalized              bool   `json:"finalized"`
	HasParcelResult        bool   `json:"hasParcelResult"`
	ParcelAccepted         bool   `json:"parcelAccepted"`
	ParcelIdentifier       string `json:"parcelIdentifier,omitempty"`
	ParcelResultReason     string `json:"parcelResultReason,omitempty"`
	// 空数组而不是 null：调用方判「这件包裹有没有后续动作」不该先判「有没有这个字段」。
	FollowUpKinds        []string `json:"followUpKinds"`
	ContinuedAttemptOpen bool     `json:"continuedAttemptOpen"`
	// continuedAttemptDecided 与 continuedAttemptOpen 并列而不折进去：为假时的「开放」只来自
	// 「无生效关闭且无当前有效终局」，不来自任何人的判断——页面据此说得出「没有人作过决定」。
	ContinuedAttemptDecided bool   `json:"continuedAttemptDecided"`
	EstablishedAt           string `json:"establishedAt"`
	SubmittedAt             string `json:"submittedAt,omitempty"`
	ResultObservedAt        string `json:"resultObservedAt,omitempty"`
	PriorTransactionID      string `json:"priorTransactionId,omitempty"`
	PriorLinkKind           string `json:"priorLinkKind,omitempty"`
	// LabelDocuments 是覆盖到这件包裹的载荷记录（逐件的那条与批的那条都算）。空数组而不是 null，理由同 followUpKinds；
	// bodyStored 为真的那条拿 digest 去 /label-documents 取本体。
	LabelDocuments []labelDocumentRowBody `json:"labelDocuments"`
	// ManualEntries 是这笔交易上由人经手的那两步的留痕（交易级，摊到它的每一行上）。空数组即建立与结果都不是人录的。
	ManualEntries []labelManualEntryBody `json:"manualEntries"`
	// 这一件在哪一票、谁家的；不在任何已接受的委托里时各格都不出现。
	parcelShipmentBody
	// Manifest 是列着这张面单、没被拒绝的交接清单，没列过即缺席；Manifestable 说它还能不能列进一张清单。
	Manifest     string `json:"manifest,omitempty"`
	Manifestable bool   `json:"manifestable"`
}

// labelManualEntryBody 是一条留痕：哪一步、谁、凭哪份原件、何时。手工建立可以没有原件。
type labelManualEntryBody struct {
	Step      string `json:"step"`
	EnteredBy string `json:"enteredBy"`
	Original  string `json:"original,omitempty"`
	EnteredAt string `json:"enteredAt"`
}

type labelDocumentRowBody struct {
	Role        string `json:"role"`
	Format      string `json:"format"`
	Granularity string `json:"granularity"`
	Digest      string `json:"digest"`
	BodyStored  bool   `json:"bodyStored"`
	ObservedAt  string `json:"observedAt"`
}

func labelTransactionRowsOf(record ports.LabelTransactionRecord) []labelTransactionRowBody {
	rows := make([]labelTransactionRowBody, 0, len(record.Parcels))
	manual := make([]labelManualEntryBody, 0, len(record.ManualEntries))
	for _, entry := range record.ManualEntries {
		manual = append(manual, labelManualEntryBody{
			Step: string(entry.Step), EnteredBy: entry.EnteredBy, Original: entry.Original, EnteredAt: entry.EnteredAt.UTC().Format(time.RFC3339Nano),
		})
	}
	for _, parcel := range record.Parcels {
		row := labelTransactionRowBody{
			TransactionID:           record.TransactionID.String(),
			ParcelID:                parcel.Parcel.String(),
			ChannelAccount:          record.ChannelAccount,
			AccountHolder:           record.AccountHolder,
			ChannelServicer:         record.ServiceProvider,
			SettlementCounterparty:  record.SettlementCounterparty,
			Contract:                record.Contract,
			Rate:                    record.Rate,
			ResponsibilityBasis:     record.ResponsibilityBasis,
			TransactionResult:       record.State.String(),
			Finalized:               record.Finalized,
			HasParcelResult:         parcel.HasResult,
			ParcelAccepted:          parcel.Accepted,
			ParcelIdentifier:        parcel.Identifier,
			ParcelResultReason:      parcel.Reason,
			FollowUpKinds:           followUpKindNames(parcel.FollowUpKinds),
			ContinuedAttemptOpen:    parcel.ContinuedAttemptOpen,
			ContinuedAttemptDecided: parcel.ContinuedAttemptDecided,
			EstablishedAt:           record.EstablishedAt.UTC().Format(time.RFC3339Nano),
			LabelDocuments:          labelDocumentRowsFor(record.Documents, parcel.Parcel),
			ManualEntries:           manual,
			parcelShipmentBody:      parcelShipmentBodyOf(parcel.Shipment, parcel.HasShipment),
			Manifest:                parcel.Manifest,
			Manifestable:            parcel.Manifestable,
		}
		if !record.SubmittedAt.IsZero() {
			row.SubmittedAt = record.SubmittedAt.UTC().Format(time.RFC3339Nano)
		}
		if !record.ResultObservedAt.IsZero() {
			row.ResultObservedAt = record.ResultObservedAt.UTC().Format(time.RFC3339Nano)
		}
		if record.PriorTransactionID != "" {
			row.PriorTransactionID = record.PriorTransactionID
			row.PriorLinkKind = record.PriorLinkKind.String()
		}
		rows = append(rows, row)
	}
	return rows
}

func labelDocumentRowsFor(documents []ports.LabelTransactionDocumentRow, parcel domain.DeclaredParcelID) []labelDocumentRowBody {
	rows := make([]labelDocumentRowBody, 0, len(documents))
	for _, document := range documents {
		covered := false
		for _, candidate := range document.CoveredParcels {
			if candidate == parcel {
				covered = true
				break
			}
		}
		if !covered {
			continue
		}
		rows = append(rows, labelDocumentRowBody{
			Role:        document.Role,
			Format:      document.Format,
			Granularity: document.Granularity.String(),
			Digest:      document.Digest,
			BodyStored:  document.BodyStored,
			ObservedAt:  document.ObservedAt.UTC().Format(time.RFC3339Nano),
		})
	}
	return rows
}

func followUpKindNames(kinds []domain.FollowUpActionKind) []string {
	names := make([]string, 0, len(kinds))
	for _, kind := range kinds {
		names = append(names, kind.String())
	}
	return names
}
