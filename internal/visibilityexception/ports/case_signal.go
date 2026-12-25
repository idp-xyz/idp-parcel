package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// CaseSignalStore 落人作的两种归案决定：为一条信号立一件案件，或把它并进一件仍在处置的案件。分诊当场立案的那一种不走这里，
// 它与分诊结论同一提交，走 SignalEpisodeStore。
type CaseSignalStore interface {
	// LockSignal 在本事务里锁住这一期，直到事务结束。两个人同时给同一条信号立案，后到的要等先到的提交后再看它归了哪件，
	// 才不会各立一件；不锁的话主键只会让后到的那一笔报错，说不出先到的是谁。
	LockSignal(ctx context.Context, tenant domain.TenantID, episode domain.EpisodeID) error
	// CaseOfSignal 答这一期归了哪件案件；没归即 false。
	CaseOfSignal(ctx context.Context, tenant domain.TenantID, episode domain.EpisodeID) (domain.CaseSignal, bool, error)
	// SaveEstablished 把新立的案件与它为之而立的那条信号同一事务写下。案件立起时已接单的，接单人就是立案的人。
	SaveEstablished(ctx context.Context, tenant domain.TenantID, exceptionCase *domain.ExceptionCase, link domain.CaseSignal) error
	SaveAttached(ctx context.Context, tenant domain.TenantID, link domain.CaseSignal) error
}
