// parcel-governance-register 是治理登记的受控进程入口（syn-wall-door-audit 票 12）：
// 运营方操作员在数据库网络内手跑，不监听任何端口。治理登记的主体是租户运营方自己，
// 信任边界是运维边界而不是商业渠道，故走受控 CLI 而不进 parcel-api 的端点面
// （ADR-0055 的业务端点章程不辖此面；接入渠道那半在票 01 另行推进）。
//
// 首批三类（票 12 裁决）：权威区间（authority-interval——`OWNERSHIP_UNRESOLVED`
// 的恢复动作落点）、暂停（suspend）与恢复（resume，四件由领域把门，无简化路径）。
// 第二批里阶段评审已开（stage-review，票 demo-intake-admission-paused/01）：一份输入固定
// 本次评审的候选版本组、记下 Go/No-Go，并随决定登记范围版本的覆盖关系——暂停按覆盖
// 关系读，读不出即保守拦，这里是那条关系唯一的登记口。接管已开（takeover，ADR-0154）：
// 调用现成 TakeOver，不加暂停或既有区间前置；HTTP 不在本入口。改归范围已开（admission-rescope）：输入给租户、
// 本产品的权威串、新的对象范围、切换时刻、依据与各项，整份一笔——旧对照结束、新对照与新范围上的区间登上。
//
// 执行链（翻译、事务、留痕、答案）在 cmd/internal/governanceregistration，管理台「试点治理」页走的是同一条。
//
// 执行者身份走双轨（票 12 裁决）：①通道技术身份（OS 进程属主、主机名）由本入口
// 自取，没有任何参数能传入或覆盖它，与登记同笔事务落 channel_execution 留痕；
// ②决定人/执行人（executedBy/decidedBy）是登记内容，由输入显式必填提供，册面语义
// 是「登记者声明了谁」。授权依据是「能运行本 CLI」这道运维边界加①的留痕，②只是
// 被记录的声明——这与 ADR-0022→ADR-0003 禁采信自报身份作授权那条链不冲突。
//
// 声明内容全部来自输入文件，进程不内置任何生产默认；真实角色名与「谁被允许运行
// 本 CLI」的授权方案属实例半边（PAR-GOV-03..07 待提供），留待租户运营方案。
//
// 本工具假设业务 schema 已由迁移作业施加，不自行迁移。
//
// 退出码：0 = 已登记/幂等重放；1 = 用法或输入不合法（含领域门拒绝与悬空引用）；
// 2 = 治理答案（权威冲突阻断、已入册但下游意图待续办——人工看过再走）；3 = 未决
// （依赖故障，登记与否未知，重跑同一命令即可续办）。
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"os/user"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/governanceregistration"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

const envDatabaseDSN = "IDP_PARCEL_POSTGRES_DSN"

// 退出码与 governanceregistration.Verdict 同值：0 = 已登记/幂等重放；1 = 用法或输入不合法；2 = 治理答案；3 = 未决。
const (
	exitUsage     = int(governanceregistration.InputRejected)
	exitUndecided = int(governanceregistration.Undecided)
)

// 子命令词就是领域封闭集 domain.ChannelCommand 的字面拼法（票 pilot-governance-context-gaps/01）：
// 入口在这里按词认命令，留痕按枚举落——两边同一个来源，集合不再靠本文件的常量单独封闭。
var (
	commandAuthorityInterval = domain.ChannelCommandAuthorityInterval.String()
	commandSuspend           = domain.ChannelCommandSuspend.String()
	commandResume            = domain.ChannelCommandResume.String()
	commandStageReview       = domain.ChannelCommandStageReview.String()
	commandTakeover          = domain.ChannelCommandTakeover.String()
	commandAdmissionRescope  = domain.ChannelCommandAdmissionRescope.String()
)

// currentChannelIdentity 取身份双轨的第①轨。结构上不存在从参数或输入文件写入它的路径。
func currentChannelIdentity() (governanceregistration.Channel, error) {
	current, err := user.Current()
	if err != nil {
		return governanceregistration.Channel{}, fmt.Errorf("取 OS 进程属主：%w", err)
	}
	hostname, err := os.Hostname()
	if err != nil {
		return governanceregistration.Channel{}, fmt.Errorf("取主机名：%w", err)
	}
	return governanceregistration.CommandLineChannel(current.Username, hostname), nil
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

func run(ctx context.Context, args []string, getenv func(string) string, out, errOut io.Writer) int {
	if len(args) < 1 {
		fmt.Fprintf(errOut, "用法：parcel-governance-register <%s|%s|%s|%s|%s|%s> -input <file>\n",
			commandAuthorityInterval, commandSuspend, commandResume, commandStageReview, commandTakeover, commandAdmissionRescope)
		return exitUsage
	}
	command := args[0]
	channelCommand, known := domain.ParseChannelCommand(command)
	if !known {
		fmt.Fprintf(errOut, "未知登记种类 %q；只开 %s、%s、%s、%s、%s、%s\n",
			command, commandAuthorityInterval, commandSuspend, commandResume, commandStageReview, commandTakeover, commandAdmissionRescope)
		return exitUsage
	}

	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	flags.SetOutput(errOut)
	input := flags.String("input", "", "登记输入 JSON 路径")
	if err := flags.Parse(args[1:]); err != nil {
		return exitUsage
	}
	if *input == "" {
		fmt.Fprintf(errOut, "%s 需要 -input <file>\n", command)
		return exitUsage
	}
	raw, err := os.ReadFile(*input)
	if err != nil {
		fmt.Fprintf(errOut, "读登记输入：%v\n", err)
		return exitUsage
	}
	dsn := getenv(envDatabaseDSN)
	if dsn == "" {
		fmt.Fprintf(errOut, "%s 未设置——登记口不猜连接串\n", envDatabaseDSN)
		return exitUsage
	}

	identity, err := currentChannelIdentity()
	if err != nil {
		fmt.Fprintf(errOut, "取通道技术身份：%v\n", err)
		return exitUndecided
	}

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		fmt.Fprintf(errOut, "连接数据库：%v\n", err)
		return exitUndecided
	}
	defer pool.Close()
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		fmt.Fprintf(errOut, "构造框架 DB：%v\n", err)
		return exitUndecided
	}
	regs, err := governanceregistration.Build(db)
	if err != nil {
		fmt.Fprintf(errOut, "装配登记口：%v\n", err)
		return exitUndecided
	}

	answer := governanceregistration.Execute(ctx, channelCommand, raw, identity, regs)
	fmt.Fprintln(out, answer.Message)
	return int(answer.Verdict)
}
