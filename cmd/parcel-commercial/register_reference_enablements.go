package main

// 本文件承载启用范围登记册的受控登记入口：register-reference-enablements 子命令，与管理台「基础数据」页上的启用 / 停用
// 调同一个登记用例。启用范围管住新登记（用户 2026-12-03 定）之后，本入口成了别的登记批的前提：种子与批量迁移要先把
// 用到的国家 / 地区与币种启用，后面登记法人、往来单位、资料与注册号类型的批才收得进来。
//
// 批内各项独立成败、逐项各起事务，重跑同一批已落项以重放回答。启用哪些国家与币种是租户取值：批文一格不代填，
// 进程不内置任何默认启用。登记责任方记本入口——授权依据是「能运行本 CLI」这道运维边界。

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/registrationjson"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// referenceEnablementRegistrant 是本入口记在册上的登记责任方：受控登记口不认识操作者，记下的是授权所凭的那道运维边界。
const referenceEnablementRegistrant = "CONTROLLED-CLI/parcel-commercial"

// enabledReferencesOn 在 db 上装启用范围的门，给本进程里各登记子命令用：与 parcel-api 装的是同一个判法、读同一本册。
func enabledReferencesOn(db *bentopg.DB) (pcapplication.EnabledReferences, error) {
	gate, err := enablement.Gate(db)
	if err != nil {
		return nil, fmt.Errorf("构造启用范围的门：%w", err)
	}
	return gate, nil
}

type referenceEnablementBatchDocument struct {
	TenantID    json.RawMessage                `json:"tenantId"`
	Enablements []referenceEnablementItemInput `json:"enablements"`
}

// referenceEnablementItemInput 与在线口的载荷逐格同名。修订与生效时点用指针：缺了是批文不成立，不替登记方补 0 或零时刻。
type referenceEnablementItemInput struct {
	Kind          string     `json:"kind"`
	Code          string     `json:"code"`
	Revision      *int       `json:"revision"`
	Status        string     `json:"status"`
	EffectiveFrom *time.Time `json:"effectiveFrom"`
	Source        string     `json:"source"`
}

func referenceEnablementCommandsFromJSON(raw []byte) ([]pcapplication.RegisterReferenceEnablementCommand, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var document referenceEnablementBatchDocument
	if err := decoder.Decode(&document); err != nil {
		return nil, fmt.Errorf("启用范围登记批不是本入口的形状：%w", err)
	}
	tenant, err := registrationjson.DocumentTenant(document.TenantID)
	if err != nil {
		return nil, err
	}
	if len(document.Enablements) == 0 {
		return nil, fmt.Errorf("启用范围登记批没有任何项")
	}
	registrant, err := pcdomain.NewOperatorSubjectReference(referenceEnablementRegistrant)
	if err != nil {
		return nil, err
	}
	commands := make([]pcapplication.RegisterReferenceEnablementCommand, 0, len(document.Enablements))
	for _, item := range document.Enablements {
		label := fmt.Sprintf("enablements/%s/%s", item.Kind, item.Code)
		kind, known := pcdomain.ReferenceKindNamed(item.Kind)
		if !known {
			return nil, fmt.Errorf("%s：未知种类 %q", label, item.Kind)
		}
		code, err := pcdomain.NewReferenceCode(item.Code)
		if err != nil {
			return nil, fmt.Errorf("%s：%w", label, err)
		}
		status, known := pcdomain.ReferenceEnablementStatusNamed(item.Status)
		if !known {
			return nil, fmt.Errorf("%s：未知状态 %q", label, item.Status)
		}
		if item.Revision == nil {
			return nil, fmt.Errorf("%s：revision 缺席：修订号不代填", label)
		}
		if item.EffectiveFrom == nil {
			return nil, fmt.Errorf("%s：effectiveFrom 缺席：生效时点不代填", label)
		}
		source, err := pcdomain.NewReferenceEnablementSource(item.Source)
		if err != nil {
			return nil, fmt.Errorf("%s：%w", label, err)
		}
		commands = append(commands, pcapplication.RegisterReferenceEnablementCommand{
			Tenant: tenant, Kind: kind, Code: code, Revision: *item.Revision, Status: status,
			EffectiveFrom: *item.EffectiveFrom, Source: source, Registrant: registrant,
		})
	}
	return commands, nil
}

func runRegisterReferenceEnablements(ctx context.Context, args []string, getenv func(string) string, out, errOut io.Writer) int {
	flags := flag.NewFlagSet("register-reference-enablements", flag.ContinueOnError)
	flags.SetOutput(errOut)
	input := flags.String("input", "", "启用范围登记批 JSON 文件路径")
	if err := flags.Parse(args); err != nil {
		return exitTechnical
	}
	if *input == "" {
		fmt.Fprintln(errOut, "register-reference-enablements 需要 -input <file>")
		return exitTechnical
	}
	raw, err := os.ReadFile(*input)
	if err != nil {
		fmt.Fprintf(errOut, "读登记批：%v\n", err)
		return exitTechnical
	}
	commands, err := referenceEnablementCommandsFromJSON(raw)
	if err != nil {
		fmt.Fprintf(errOut, "%v\n", err)
		return exitTechnical
	}

	db, cleanup, err := openDatabase(ctx, getenv)
	if err != nil {
		fmt.Fprintf(errOut, "%v\n", err)
		return exitTechnical
	}
	defer cleanup()

	registry, err := pcpostgres.NewReferenceEnablements(db)
	if err != nil {
		fmt.Fprintf(errOut, "构造启用范围登记册：%v\n", err)
		return exitTechnical
	}
	handler := pcapplication.NewRegisterReferenceEnablementHandler(registry, systemClock{})

	attention := false
	for index, command := range commands {
		var result pcapplication.ReferenceEnablementResult
		err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			var handleErr error
			result, handleErr = handler.Register(txCtx, command)
			return handleErr
		})
		label := fmt.Sprintf("第 %d/%d 项 %s %s r%d %s", index+1, len(commands), command.Kind, command.Code, command.Revision, command.Status)
		if err != nil {
			fmt.Fprintf(errOut, "%s：技术失败，批在此停下：%v\n", label, err)
			return exitTechnical
		}
		detail := ""
		if cause := result.Cause(); cause != nil {
			detail = fmt.Sprintf("（%s：%v）", result.Refusal(), cause)
		}
		fmt.Fprintf(out, "%s：%s%s\n", label, result.Outcome(), detail)
		switch result.Outcome() {
		case pcapplication.ReferenceEnablementContentConflict, pcapplication.ReferenceEnablementNotAccepted:
			attention = true
		}
	}
	if attention {
		return exitAttention
	}
	return exitLanded
}
