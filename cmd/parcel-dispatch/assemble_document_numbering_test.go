package main

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// 本文件证派发进程装上了编号组件（ADR-0355 决定四、六）：原先那一项密钥文件配置还设着时启动即退，与 parcel-api 同一个判法；
// 装出的取号编排在本进程的库上、在本进程开的事务里出得了号。本进程要开立的单据（自动截单的对账单、自动立案的异常
// 案件等）由各自的实现票去接，这里不接任何一类的开立。

// Covers: 加扰密钥由租户在页面上生成，实例配置里那一项密钥文件不读——还设着它时派发进程在开池之前带原因退出。
// 不需要真实 PostgreSQL：要证的就是还没连库就停下。
func TestAssemblyFailsWhenTheRetiredScrambleSecretsFileIsStillSet(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	base := startupEnv("postgres://parcel:parcel@127.0.0.1:1/postgres?sslmode=disable")
	env := func(name string) string {
		if name == docnumber.RetiredScrambleSecretsFileEnv {
			return "/secrets/document-number-secrets.json"
		}
		return base(name)
	}
	beat, cleanup, err := assembleDispatcher(ctx, env, discardLogger())
	if err == nil {
		if cleanup != nil {
			cleanup()
		}
		t.Fatalf("已停用的密钥文件配置还设着却装配成功了：%v", beat)
	}
	if !errors.Is(err, docnumber.ErrRetiredScrambleSecretsFile) {
		t.Fatalf("错误未指向那一项停用的配置，装配点没在开池之前查它：%v", err)
	}
}

// Covers: ADR-0355 决定三、四——派发进程装出的取号编排在本进程的库上出号：对账单按开立方（结算账户）交来的业务时区，
// 异常案件按租户的单据编号时区；取号在本进程开的事务里，事务外即拒。
func TestDispatchAssemblesDocumentNumbering(t *testing.T) {
	dsn := migratedDatabase(t)

	beat, cleanup, err := assembleDispatcher(t.Context(), startupEnv(dsn), discardLogger())
	if err != nil {
		t.Fatalf("派发器装配失败：%v", err)
	}
	t.Cleanup(cleanup)
	if beat == nil {
		t.Fatal("装配成功却没有交回一拍")
	}

	pool, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	numbers, err := buildDocumentNumbers(db)
	if err != nil {
		t.Fatalf("装编号组件：%v", err)
	}
	if _, err := numbers.Registrations.RegisterTimeZone(t.Context(), docnumber.RegisterTimeZoneCommand{
		Tenant: "SYN-TENANT-01", TimeZone: "Asia/Shanghai", EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), RegisteredBy: "SYN-TEST",
	}); err != nil {
		t.Fatalf("登单据编号时区：%v", err)
	}
	if _, err := numbers.Assigner.Assign(t.Context(), docnumber.IssueRequest{
		Tenant: "SYN-TENANT-01", Type: "EXCEPTION_CASE", IsUsed: func(context.Context, string) (bool, error) { return false, nil },
	}); !errors.Is(err, docnumber.ErrTransactionRequired) {
		t.Fatalf("事务外取号：%v", err)
	}

	var statement, exceptionCase docnumber.Assignment
	err = db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		unused := func(context.Context, string) (bool, error) { return false, nil }
		var err error
		if statement, err = numbers.Assigner.Assign(ctx, docnumber.IssueRequest{
			Tenant: "SYN-TENANT-01", Type: "CUSTOMER_STATEMENT", IssuerTimeZone: "Asia/Singapore", IsUsed: unused,
		}); err != nil {
			return err
		}
		exceptionCase, err = numbers.Assigner.Assign(ctx, docnumber.IssueRequest{Tenant: "SYN-TENANT-01", Type: "EXCEPTION_CASE", IsUsed: unused})
		return err
	})
	if err != nil {
		t.Fatalf("在本进程的事务里取号：%v", err)
	}
	if statement.Outcome != docnumber.NumberAssigned || statement.TimeZone != "Asia/Singapore" ||
		!strings.HasPrefix(statement.Number, "STMT-") || !strings.HasSuffix(statement.Number, "-00001") {
		t.Fatalf("对账单：%+v", statement)
	}
	if exceptionCase.Outcome != docnumber.NumberAssigned || exceptionCase.TimeZone != "Asia/Shanghai" ||
		!strings.HasPrefix(exceptionCase.Number, "EX-") || !strings.HasSuffix(exceptionCase.Number, "-0001") {
		t.Fatalf("异常案件：%+v", exceptionCase)
	}
}
