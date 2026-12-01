package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件是面单文件本体的存放口。聚合上的载荷记录只存引用（摘要与定位符，ADR-0092 决定二）；本体本身是技术
// 组件的事，放在这个口后面。此前这个组件不存在，所以每条记录都只有摘要——纯末端那条线要打面单，没有本体打不出来。

// LabelDocumentBody 是一份件的本体：格式沿用记录上的词，媒体类型给下载口写响应头用，字节是收到的原样。
type LabelDocumentBody struct {
	Format    domain.LabelDocumentFormat
	MediaType string
	Bytes     []byte
}

// LabelDocumentProvenance 是这份本体从哪来：渠道连接器交来的两格都空；操作员从渠道门户下载后上传的，记是谁、凭哪份原件。
type LabelDocumentProvenance struct {
	EnteredBy string
	Original  string
	StoredAt  time.Time
}

// StoredLabelDocument 是存放之后交回的两个引用：摘要由本体算出，定位符由存放方给出，两者一起进聚合上的载荷记录。
type StoredLabelDocument struct {
	Digest  domain.LabelDocumentDigest
	Locator domain.LabelDocumentLocator
}

// LabelDocumentStore 存与取面单文件本体。
//
// Store 只在事务里写：本体与载荷记录同笔落——只落本体是一份没人指着的文件，只落记录是一个指向空处的定位符。
// 同租户同摘要再存一次是同一份件，答既有的定位符、不另占一份。Find 按摘要取回本体；不在即 found 为假，不是错误。
type LabelDocumentStore interface {
	StoreLabelDocument(
		ctx context.Context,
		tenant domain.TenantID,
		body LabelDocumentBody,
		provenance LabelDocumentProvenance,
	) (StoredLabelDocument, error)
	FindLabelDocument(
		ctx context.Context,
		tenant domain.TenantID,
		digest domain.LabelDocumentDigest,
	) (LabelDocumentBody, bool, error)
}
