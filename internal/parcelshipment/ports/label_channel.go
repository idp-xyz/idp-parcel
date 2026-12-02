package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件是朝末端渠道取面单的**出向**端口。本包其余端口都朝内（存取聚合、读面），出向是
// 头一条，形状因此按 ADR-0090 定的出向契约走，不照本包内向端口的样子写。
//
// 形状要容下六家末端渠道公开文档上的四处差异而不被撑破——它们指向类型而不是取值，逐条的
// 落点记在下面各自的注释里。任何一家的账号、字段名、格式取值与 DPI 都不在这里（实例半边，
// `PAR-INT-02`／`PAR-SET-03`）。

// 「面单粒度是否恒为包裹」这处差异的落点是 `domain.LabelDocumentGranularity`，不在本包。
//
// 它本来在这里，随 ADR-0092 挪进领域：载荷记录进了聚合，而粒度是那条记录的结构分叉（决定
// 「这份件对应哪些包裹」），不是只在线上存在的传输细节。留在本包会成两份——领域不能 import
// ports（会成环），于是那边只能再声明一个同名枚举，两份迟早在某一格上分家。

// LabelDocumentAvailability 说面单件此刻在不在手上。
//
// **这是四处差异里的「取面单与下单是否同一次调用」。** 有渠道一次下单调用同时回单号与面单，
// 有渠道要先建单、再购买、再单独取件，面单是第三次调用才拿到的。用一个「有没有面单」的
// 布尔表达不了两者的区别——`false` 在前一种是失败，在后一种是正常的中间态。
//
// LabelDocumentsNotProducedByChannel 是第三格，不是凑数：公开文档里存在「受理了但按约定
// 不回图件」与「回的是取件码而非面单」两种应答。**「取了面单」与「回了图件」不是同一件事**，
// 合成两格会让一次正常受理被读成取件失败，从而触发一次本不该有的重取。
type LabelDocumentAvailability uint8

const (
	LabelDocumentAvailabilityInvalid LabelDocumentAvailability = iota
	LabelDocumentsReturnedWithSubmission
	LabelDocumentsAwaitSeparateFetch
	LabelDocumentsNotProducedByChannel
)

func (availability LabelDocumentAvailability) String() string {
	switch availability {
	case LabelDocumentsReturnedWithSubmission:
		return "RETURNED_WITH_SUBMISSION"
	case LabelDocumentsAwaitSeparateFetch:
		return "AWAIT_SEPARATE_FETCH"
	case LabelDocumentsNotProducedByChannel:
		return "NOT_PRODUCED_BY_CHANNEL"
	default:
		return ""
	}
}

// LabelChannelQuerySupport 说这一家提不提供查询口。
//
// ADR-0090 决定六要求每个出向端口都配一个查询能力，并明写查不了的要**如实记为「该源无查询
// 口」，不得以重发顶替**。它单独成格而不是让查询交回一个失败处置，是因为两者的续办完全
// 不同：查询失败可以再查一次，无查询口则要交人对账，再查一万次也不会有答案。
type LabelChannelQuerySupport uint8

const (
	LabelChannelQuerySupportInvalid LabelChannelQuerySupport = iota
	LabelChannelQueryOffered
	LabelChannelQueryNotOfferedByChannel
)

func (support LabelChannelQuerySupport) String() string {
	switch support {
	case LabelChannelQueryOffered:
		return "OFFERED"
	case LabelChannelQueryNotOfferedByChannel:
		return "NOT_OFFERED_BY_CHANNEL"
	default:
		return ""
	}
}

// LabelDocument 是渠道交回的一份件。
//
// **这是四处差异里的「一次结果是否只有一份图件」。** 有渠道一次结果回多份件——面单之外另有
// 随附图件、签名图件与条码图件；它们不可互换，因此各自成行并自带角色，而不是塞进一个
// 「载荷」字段由读的人猜哪份是面单。
//
// Role 与 Format 是渠道声明的取值，机制不列举也不校验其集合：哪家回什么格式、什么角色属
// 实例半边。把它们做成封闭枚举会在接第一家真渠道时就被撑破，而撑破的表现是一个认不出的
// 取值被译成零值。
//
// CoveredParcels 在 `domain.LabelDocumentPerBatch` 时列出该件覆盖的全部包裹，在
// `domain.LabelDocumentPerParcel` 时恰一件。**这条不变量在本层没有守卫**：本包按仓内约定
// 只放记录结构，构造门在领域侧——`AppendLabelDocument` 按粒度分两条把它守住。
//
// Digest 是收到本体那一刻算出的完整性摘要。适配器**必须**在字节还在手上时算出它：它是
// 「我们确实收到过这份件」的全部证据，而本体今天没有存放处（ADR-0092 决定二），漏算之后
// 事后补不回来。
//
// Content 是件的字节，在这里只是过路：本体不进领域也不进库，交由存放端口，未配置时如实
// 答未配置——载荷记录照记，定位符留空。
type LabelDocument struct {
	Role           string
	Format         string
	Granularity    domain.LabelDocumentGranularity
	CoveredParcels []domain.DeclaredParcelID
	Digest         string
	Content        []byte
}

// LabelChannelParcelOutcome 是渠道对某一件包裹给出的结果，与领域侧的逐包裹结果同形。
//
// HasResult 与 Accepted 分开的理由同读面那一行：结果未回时 Accepted 的零值读作「未受理」，
// 就是把「还没有结果」当成失败处理。部分成功因此表达得出——一笔交易里有的包裹有结果、
// 有的没有，两层结果不互推。
type LabelChannelParcelOutcome struct {
	Parcel          domain.DeclaredParcelID
	HasResult       bool
	Accepted        bool
	Identifier      string
	ReasonReference string
}

// LabelChannelRequest 是三个出向操作共用的请求头。
//
// **幂等锚取领域侧已有的身份，不新造传输层的键**（ADR-0090 决定四）。因此这里有
// TransactionID 与 CoveredParcels，没有 `IdempotencyKey` 一类字段——多一套键就会有两套键不
// 一致的时候，而那时没有规则说谁算数。
//
// Configuration 零值即未配置，适配器据此交回 outbound.NotConfigured 并不得发起调用。
type LabelChannelRequest struct {
	Tenant         domain.TenantID
	TransactionID  domain.LabelTransactionID
	CoveredParcels []domain.DeclaredParcelID
	Configuration  outbound.ChannelConfiguration
	// Settings 是渠道端点上登记的固定取值（domain.LabelChannelEndpoint.Settings）：mailClass 一类渠道要的、委托资料里没有的格。
	// 键由各家适配器定义；适配器只读自己认识的键。
	Settings map[string]string
	// Content 是这一次要买的面单的内容：寄收件、逐件重量尺寸、渠道面单号（查询与作废用）。由编排经 LabelRequestContentSource 从
	// 委托资料译出，适配器不再读任何册——它只做线格式翻译。提交时必带；查询与取件时可只带 Parcels 与渠道面单号。
	Content LabelRequestContent
}

// LabelPartyContent 是面单上一方（寄件或收件）的内容。空串即委托资料里没映到或没报——哪些必填由渠道定，适配器判。
type LabelPartyContent struct {
	Name       string
	Company    string
	Street1    string
	Street2    string
	City       string
	Region     string
	PostalCode string
	Country    string
	Phone      string
	Email      string
}

// LabelParcelContent 是一件包裹在面单请求上的内容：重量与尺寸取客户申报的字面值与单位（不换算，换算归适配器按渠道要求做）；
// ChannelIdentifier 是渠道已给的面单号（查询下落、作废、取件时带）。
type LabelParcelContent struct {
	Parcel            domain.DeclaredParcelID
	WeightValue       string
	WeightUnit        string
	Length            string
	Width             string
	Height            string
	DimensionUnit     string
	CustomerReference string
	ChannelIdentifier string
}

// LabelRequestContent 是一次面单请求的内容：两方加逐件。
type LabelRequestContent struct {
	Shipper   LabelPartyContent
	Recipient LabelPartyContent
	Parcels   []LabelParcelContent
}

// LabelSubmissionOutcome 是提交给渠道那一次的结果。
type LabelSubmissionOutcome struct {
	// Outcome 是这一次调用落在哪一格，连同该格的依据引用。它由适配器判定，**不得从 HTTP
	// 状态码推出**（ADR-0090 决定三）：状态码在出向侧什么都不保证，公开文档里就有恒回 200、
	// 成败在响应体里的渠道，照状态码读会把每一次失败读成成功。
	//
	// 收 outbound.Outcome 而不是裸的 Disposition，是为了让`确证未受理`那一格过得了举证门——
	// 它只能由 outbound.NotAccepted 交出，而那个构造器举不出实据时会降级。
	Outcome              outbound.Outcome
	ChannelReference     string
	ParcelOutcomes       []LabelChannelParcelOutcome
	DocumentAvailability LabelDocumentAvailability
	Documents            []LabelDocument
}

// LabelDocumentFetchOutcome 是单独一次取件调用的结果。
//
// 它与提交分开成一个操作，正是「取面单与下单不一定同一次调用」那一处差异的落点：对同次
// 回件的渠道，编排根本不会走到这里；对分次回件的渠道，这一次调用有它自己的处置格——提交
// 已经受理、取件却超时，是一个必须表达得出的组合。
type LabelDocumentFetchOutcome struct {
	Outcome      outbound.Outcome
	Availability LabelDocumentAvailability
	Documents    []LabelDocument
}

// LabelSubmissionQueryOutcome 是查询原提交下落的结果。
type LabelSubmissionQueryOutcome struct {
	// Support 要先看。它答 LabelChannelQueryNotOfferedByChannel 时 Outcome 无意义，
	// 这一笔只能交人对账。
	Support LabelChannelQuerySupport
	// Outcome 说的是**原提交**落在哪一格，不是这次查询调用本身的成败。两者很容易被读混，
	// 而读混的代价是实在的：查询调用自己超时应当再查一次，原提交查出`确证未受理`才是准许
	// 重发的那一格。查询调用本身的技术失败走 error。
	Outcome              outbound.Outcome
	ParcelOutcomes       []LabelChannelParcelOutcome
	DocumentAvailability LabelDocumentAvailability
}

// LabelChannelGateway 是朝末端渠道取面单的出向端口。
//
// 三个方法交回的都是已经分好格的封闭代数，不是 `*http.Response`，也不是裸 error
// （ADR-0090 决定三，形状同 ADR-0031 对自有仓储端口的要求）。
//
// **error 只留给调用方的错**——请求不合法、上下文取消。线路上的一切都必须落进 Disposition：
// 把超时或连接失败交回 error，就等于把「对端受理了没有」这一问漏掉了，而那正是整条出向链
// 上唯一难逆转的一问。
//
// 各家渠道的适配器逐家另立在 `adapters/channel/<渠道>` 下，每家认一个渠道端点上的 kind；合成替身只在测试包。
// 哪一笔交易走哪一家，由交易的渠道账号登记的渠道端点决定（LabelChannelEndpointRegistry），本口不选。
type LabelChannelGateway interface {
	SubmitLabelRequest(ctx context.Context, request LabelChannelRequest) (LabelSubmissionOutcome, error)
	FetchLabelDocuments(ctx context.Context, request LabelChannelRequest) (LabelDocumentFetchOutcome, error)
	QuerySubmission(ctx context.Context, request LabelChannelRequest) (LabelSubmissionQueryOutcome, error)
}

// LabelChannelReadiness 是适配器在发起之前能自查的那一半配置：凭据变量有没有值、这家渠道要的固定取值齐不齐。实现了它的
// 适配器，出向编排在改交易状态之前先问一次；列出缺口即按未配置答，不发起调用、不动交易（ADR-0090 决定五）。不问它的话，
// 这些缺口要等调用时才以`确证未受理`露出来，而那时交易已经标成`已提交渠道`、只能定成失败再另建一笔重试。
type LabelChannelReadiness interface {
	MissingConfiguration(request LabelChannelRequest) []string
}

// LabelChannelVoider 是作废一张已买面单的出向口。不是每家渠道都有：适配器实现了它，这家渠道才有作废；没实现的由编排答
// 「该渠道无作废口」，操作员在渠道门户上作废之后走后续动作口记下。identifier 是渠道给那张面单的号。
//
// 处置格与 LabelChannelGateway 同一套纪律：线路上的一切落进处置，error 只留给调用方的错。作废不带内容——request 上只读
// Configuration 与 Settings。
type LabelChannelVoider interface {
	VoidLabel(ctx context.Context, request LabelChannelRequest, identifier string) (outbound.Outcome, error)
}
