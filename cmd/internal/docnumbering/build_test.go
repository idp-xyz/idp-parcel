package docnumbering

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 加扰密钥由租户生成（用户 2026-12-03 定）——共享装配在真库上：没生成时用加扰的模板登记即拒；生成包在事务里，
// 再生成答已存在、那一把的登记事实不变；之后加扰模板登得上，读口答已生成与登记人，取号在调用方事务里出得了加扰号；
// 别的租户不因此有密钥。
func TestBuildGeneratesTheScrambleSecretOnARealDatabase(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	numbers, err := Build(db)
	if err != nil {
		t.Fatal(err)
	}
	const tenant = "SYN-TENANT-01"
	ctx := t.Context()
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	rule := docnumber.RegisterRuleCommand{Tenant: tenant, Type: "CLAIM", Template: "CLM-{yyyy}-{seqx:6}", EffectiveFrom: start, RegisteredBy: "SYN-TEST"}
	if _, err := numbers.Registrations.RegisterRule(ctx, rule); !errors.Is(err, docnumber.ErrScrambleSecretNotConfigured) {
		t.Fatalf("scrambled template before any secret: %v", err)
	}

	command := docnumber.GenerateScrambleSecretCommand{Tenant: tenant, RegisteredBy: "SYN-TEST"}
	first, err := numbers.Registrations.GenerateScrambleSecret(ctx, command)
	if err != nil || first.Outcome != docnumber.ScrambleSecretGenerated || !first.Standing.Established || first.Standing.RegisteredBy != "SYN-TEST" {
		t.Fatalf("first generation: %+v %v", first, err)
	}
	again, err := numbers.Registrations.GenerateScrambleSecret(ctx, docnumber.GenerateScrambleSecretCommand{Tenant: tenant, RegisteredBy: "SYN-OTHER"})
	if err != nil || again.Outcome != docnumber.ScrambleSecretExisting || again.Standing.RegisteredBy != "SYN-TEST" || !again.Standing.RegisteredAt.Equal(first.Standing.RegisteredAt) {
		t.Fatalf("second generation must answer the standing secret: %+v %v", again, err)
	}

	if registered, err := numbers.Registrations.RegisterRule(ctx, rule); err != nil || registered.Outcome != docnumber.VersionRegistered {
		t.Fatalf("scrambled template after the secret: %+v %v", registered, err)
	}
	view, err := numbers.Reader.Read(ctx, tenant)
	if err != nil || !view.ScrambleSecret.Established || view.ScrambleSecret.RegisteredBy != "SYN-TEST" {
		t.Fatalf("read: %+v %v", view.ScrambleSecret, err)
	}
	if other, err := numbers.Reader.Read(ctx, "SYN-TENANT-02"); err != nil || other.ScrambleSecret.Established {
		t.Fatalf("another tenant got a secret: %+v %v", other.ScrambleSecret, err)
	}

	if _, err := numbers.Registrations.RegisterTimeZone(ctx, docnumber.RegisterTimeZoneCommand{Tenant: tenant, TimeZone: "Asia/Shanghai", EffectiveFrom: start, RegisteredBy: "SYN-TEST"}); err != nil {
		t.Fatal(err)
	}
	var assignment docnumber.Assignment
	err = db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		assigned, err := numbers.Assigner.Assign(txCtx, docnumber.IssueRequest{
			Tenant: tenant, Type: "CLAIM", IsUsed: func(context.Context, string) (bool, error) { return false, nil },
		})
		assignment = assigned
		return err
	})
	if err != nil || assignment.Outcome != docnumber.NumberAssigned || !strings.HasPrefix(assignment.Number, "CLM-") || len(assignment.Number) != len("CLM-2026-000000") {
		t.Fatalf("scrambled number: %+v %v", assignment, err)
	}
}

// Covers: ADR-0355 决定三、四、六——共享装配在真库上装出的一套：登记包在事务里（同内容重放答已存在）、读口看得见
// 登记、取号在调用方事务里出号，撞号时调用方回滚，取过的流水一并释放。
func TestBuildAssemblesOneSetOnARealDatabase(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	numbers, err := Build(db)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Build(nil); err == nil {
		t.Fatal("nil db was accepted")
	}

	command := docnumber.RegisterTimeZoneCommand{
		Tenant: "SYN-TENANT-01", TimeZone: "Asia/Shanghai", EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), RegisteredBy: "SYN-TEST",
	}
	first, err := numbers.Registrations.RegisterTimeZone(t.Context(), command)
	if err != nil || first.Outcome != docnumber.VersionRegistered {
		t.Fatalf("register: %+v %v", first, err)
	}
	if replay, err := numbers.Registrations.RegisterTimeZone(t.Context(), command); err != nil || replay.Outcome != docnumber.VersionExisting {
		t.Fatalf("replay: %+v %v", replay, err)
	}
	view, err := numbers.Reader.Read(t.Context(), "SYN-TENANT-01")
	if err != nil || view.NumberingTimeZone == nil || len(view.Types) == 0 {
		t.Fatalf("read: %+v %v", view, err)
	}

	issue := func(isUsed func(context.Context, string) (bool, error), rollBack bool) (docnumber.Assignment, error) {
		var assignment docnumber.Assignment
		rolledBack := errors.New("the issuing transaction rolls back")
		err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			assigned, err := numbers.Assigner.Assign(ctx, docnumber.IssueRequest{Tenant: "SYN-TENANT-01", Type: "BOOKING", IsUsed: isUsed})
			assignment = assigned
			if err == nil && rollBack {
				return rolledBack
			}
			return err
		})
		if errors.Is(err, rolledBack) {
			err = nil
		}
		return assignment, err
	}
	collision, err := issue(func(context.Context, string) (bool, error) { return true, nil }, true)
	if err != nil || collision.Outcome != docnumber.NumberingRuleCollision || collision.Skipped != docnumber.MaxSkippedNumbers {
		t.Fatalf("collision: %+v %v", collision, err)
	}
	assigned, err := issue(func(context.Context, string) (bool, error) { return false, nil }, false)
	if err != nil || assigned.Outcome != docnumber.NumberAssigned || !strings.HasSuffix(assigned.Number, "-00001") {
		t.Fatalf("after the rolled-back collision the first value should be free again: %+v %v", assigned, err)
	}
}

func TestReviewedScheduleLifecycle(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	n, err := Build(db)
	if err != nil {
		t.Fatal(err)
	}
	const tenant = "SYN-PLAN"
	ctx := t.Context()
	read := func() docnumber.RegisterView {
		v, e := n.Reader.Read(ctx, tenant)
		if e != nil {
			t.Fatal(e)
		}
		return v
	}
	version := func() docnumber.Change {
		return docnumber.Change{Revision: read().Revision, Reason: "系统初始化", Immediate: true}
	}
	zone := docnumber.RegisterTimeZoneCommand{Tenant: tenant, RegisteredBy: "SYN-OPS", TimeZone: "Asia/Shanghai", Change: version()}
	z, e := n.Registrations.RegisterTimeZone(ctx, zone)
	if e != nil || z.Outcome != docnumber.VersionRegistered || read().NumberingTimeZone.Reason != "系统初始化" {
		t.Fatalf("zone %+v %v", z, e)
	}
	if _, e = n.Registrations.RegisterTimeZone(ctx, zone); !errors.Is(e, docnumber.ErrReviewChanged) {
		t.Fatalf("stale write %v", e)
	}
	// 开立方未用于分段时也能查到实际使用过的号段，不能把共享流水误当成客户独立流水。
	err = db.Transactor().WithinTransaction(ctx, func(tx context.Context) error {
		_, err := n.Assigner.Assign(tx, docnumber.IssueRequest{Tenant: tenant, Type: "SHIPMENT", Context: map[docnumber.ContextToken]string{docnumber.ContextOwner: "SYN-OWNER"}, IsUsed: func(context.Context, string) (bool, error) { return false, nil }})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	q := docnumber.UsageQuery{Type: "SHIPMENT", Issuer: "SYN-OWNER"}
	used, err := n.Reader.FindSeries(ctx, tenant, q)
	if err != nil || len(used) != 1 || used[0].Series != "" || used[0].LastSequence != 1 {
		t.Fatalf("issuer lookup: %+v %v", used, err)
	}
	if other, err := n.Reader.FindSeries(ctx, "SYN-OTHER", q); err != nil || len(other) != 0 {
		t.Fatalf("cross tenant: %+v %v", other, err)
	}
	future := time.Now().UTC().Add(72 * time.Hour).Truncate(time.Second)
	zone.TimeZone = "America/New_York"
	zone.Change = version()
	zone.Change.Immediate = false
	zone.EffectiveFrom = future
	if _, e = n.Registrations.RegisterTimeZone(ctx, zone); e != nil {
		t.Fatal(e)
	}
	const template = "P{yyyy}{mm}{seq:8}"
	req := docnumber.PreviewRequest{Tenant: tenant, Type: "SHIPMENT", Template: template, At: future}
	p, e := n.Reader.Preview(ctx, req)
	if e != nil || p.TimeZone != zone.TimeZone || len(p.Overlaps) == 0 || p.Review == "" {
		t.Fatalf("%+v %v", p, e)
	}
	rule := docnumber.RegisterRuleCommand{Tenant: tenant, Type: req.Type, Template: template, RegisteredBy: "SYN-OPS", EffectiveFrom: future, Change: version()}
	rule.Change.Immediate = false
	rule.Change.Review = p.Review
	if _, e = n.Registrations.RegisterRule(ctx, rule); !errors.Is(e, docnumber.ErrReviewChanged) {
		t.Fatalf("unconfirmed %v", e)
	}
	rule.Change.ConfirmOverlap = true
	rule.StartSequence = 2
	if _, e = n.Registrations.RegisterRule(ctx, rule); !errors.Is(e, docnumber.ErrReviewChanged) {
		t.Fatalf("stale preview %v", e)
	}
	rule.StartSequence = 1
	if _, e = n.Registrations.RegisterRule(ctx, rule); e != nil {
		t.Fatal(e)
	}
	rule.Change = docnumber.Change{Revision: read().Revision, Reason: "调整排期", Withdraw: true}
	if out, e := n.Registrations.RegisterRule(ctx, rule); e != nil || out.Outcome != docnumber.VersionWithdrawn {
		t.Fatalf("%+v %v", out, e)
	}
	zone.Change = docnumber.Change{Revision: read().Revision, Reason: "调整排期", Withdraw: true}
	if _, e = n.Registrations.RegisterTimeZone(ctx, zone); e != nil {
		t.Fatal(e)
	}
	v := read()
	if v.NumberingTimeZoneVersions[1].Withdrawal == nil || v.NumberingTimeZoneVersions[1].Withdrawal.By != "SYN-OPS" {
		t.Fatal(v.NumberingTimeZoneVersions)
	}
	for _, r := range v.Types {
		if r.Declaration.Code == "SHIPMENT" && (len(r.Versions) != 1 || r.Versions[0].Withdrawal == nil) {
			t.Fatal(r)
		}
	}
	if after, e := n.Reader.Preview(ctx, req); e != nil || after.TimeZone != "Asia/Shanghai" {
		t.Fatalf("withdrawal: %v %v", after, e)
	}
	zone.Change.Revision = v.Revision
	zone.EffectiveFrom = z.Version.EffectiveFrom
	if _, e = n.Registrations.RegisterTimeZone(ctx, zone); !errors.Is(e, docnumber.ErrScheduleClosed) {
		t.Fatal("withdrew active zone")
	}
}
