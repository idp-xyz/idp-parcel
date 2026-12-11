package postgres_test

import (
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// PBC-08 行为面负向证据（bento-gate-reeval 票 02）：留痕写口在无事务上下文必须被
// RequireExecutor 拒绝。留痕完整性校验在守卫之前（留白拒绝是它自己的门），所以这里
// 用一条完整轨迹让请求走到守卫——断言只看 ErrTransactionRequired。
func TestChannelExecutionWritesRefuseToRunOutsideATransaction(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	ctx := t.Context()

	executions, err := adapter.NewChannelExecutions(db)
	if err != nil {
		t.Fatalf("构造留痕库：%v", err)
	}
	trace := adapter.ChannelExecution{
		Command:         domain.ChannelCommandAuthorityInterval,
		RecordReference: "interval-ntx",
		OSUser:          "operator",
		Hostname:        "workstation",
		Outcome:         "REGISTERED",
		ExecutedAt:      time.Date(2026, 8, 25, 9, 0, 0, 0, time.UTC),
	}
	if err := executions.Append(ctx, trace); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务追加留痕应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// 提议册的三个写口（提议、锁、关上）同受 RequireExecutor 约束：确认要把「锁住、交登记用例、关上」放进调用方开的同一笔。
func TestRegistrationProposalWritesRefuseToRunOutsideATransaction(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	ctx := t.Context()
	proposals, err := adapter.NewRegistrationProposals(db)
	if err != nil {
		t.Fatalf("构造提议册：%v", err)
	}
	at := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	proposal, err := domain.NewRegistrationProposal("SYN-PROPOSAL-NTX", domain.ChannelCommandResume, []byte(`{}`), "OPERATOR/SYN-ISSUER#alice", at)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := proposals.Propose(ctx, proposal, "SYN-DIGEST"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务提议应返回 ErrTransactionRequired，实得：%v", err)
	}
	if _, _, err := proposals.Lock(ctx, "SYN-PROPOSAL-NTX"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务锁提议应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := proposals.Close(ctx, "SYN-PROPOSAL-NTX", domain.ProposalWithdrawn, "OPERATOR/SYN-ISSUER#alice", at, "", ""); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务关提议应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// 范围版本名称的写口同受 RequireExecutor 约束：起名由登记台开一笔事务来写。
func TestScopeVersionNameWriteRefusesToRunOutsideATransaction(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	names, err := adapter.NewScopeVersionNames(db)
	if err != nil {
		t.Fatalf("构造名称表：%v", err)
	}
	named, err := domain.NewScopeVersionName("SYN-SCOPE/ntx@v1", "SYN 范围", "", "OPERATOR/SYN-ISSUER#alice", time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if err := names.Put(t.Context(), named); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务起名应返回 ErrTransactionRequired，实得：%v", err)
	}
}
