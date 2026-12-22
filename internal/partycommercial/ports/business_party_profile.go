package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// BusinessPartyProfileSaveOutcome 是一笔参与方资料修订在持久化面的落点，判据同 LegalEntityProfileSaveOutcome（ADR-0031）：
// `已登记`是同键同内容的重放，`内容冲突`是同修订号携带不同内容。两本资料册各引各的主体，不共用一个落点类型。
type BusinessPartyProfileSaveOutcome uint8

const (
	BusinessPartyProfileSaveOutcomeInvalid BusinessPartyProfileSaveOutcome = iota
	BusinessPartyProfileSaved
	BusinessPartyProfileAlreadyRegistered
	BusinessPartyProfileContentConflict
)

// BusinessPartyProfileRegistry 是参与方资料登记册的写入面（ADR-0369）：键 = 租户 + 往来单位 + 修订，修订不可覆盖。
// LoadLatestBusinessPartyProfile 取最新修订给写入用例做修订连续性检查；从未登记答 found=false，读取失败走 error。
type BusinessPartyProfileRegistry interface {
	SaveBusinessPartyProfile(
		ctx context.Context,
		revision domain.BusinessPartyProfileRevision,
	) (BusinessPartyProfileSaveOutcome, error)
	LoadLatestBusinessPartyProfile(
		ctx context.Context,
		tenant domain.TenantID,
		party domain.PartyID,
	) (domain.BusinessPartyProfileRevision, bool, error)
}

// RecordedBusinessPartyProfileRevision 是读回的一笔修订连同它落册的时刻：修订本身没有「此刻的状态」，哪一笔此刻有效由
// domain.EffectiveBusinessPartyProfileRevision 回答。
type RecordedBusinessPartyProfileRevision struct {
	Revision   domain.BusinessPartyProfileRevision
	RecordedAt time.Time
	// RegisteredBy 是登记这一笔的操作者引用（domain.registrantMark）；空串即未记录——本格落地之前的行与受控命令登记的行。
	RegisteredBy string
}

// BusinessPartyProfileHistoryRead 按单个往来单位交回登记册上的全部修订，按修订号升序。不在册与跨租户同形：零行、无错。
// 一条修订链就是要全部交出——截掉一段，追溯生效的修订就可能恰好落在截掉的那段里。
type BusinessPartyProfileHistoryRead interface {
	ListBusinessPartyProfileRevisions(
		ctx context.Context,
		tenant domain.TenantID,
		party domain.PartyID,
	) ([]RecordedBusinessPartyProfileRevision, error)
}

// BusinessPartyContactRow 是通讯录的一行：一家往来单位此刻生效的那一版资料里，与找人有关的几格。
type BusinessPartyContactRow struct {
	PartyID         string
	ProfileRevision int
	Names           []domain.LocalizedPartyName
	Contacts        []domain.LegalEntityContact
}

// BusinessPartyContactBookRead 一次交回各往来单位的联系人：管理台跨单位按职能找人，逐家读修订历史就要问与单位数一样多次。
// 只收此刻有生效资料的单位；公司主体所在的单位不在内，它们的联系人登在公司主体资料上。开票资料与收款账户不随行交出——找人
// 用不着。
type BusinessPartyContactBookRead interface {
	ListBusinessPartyContacts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[BusinessPartyContactRow], error)
}
