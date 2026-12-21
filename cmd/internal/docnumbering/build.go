package docnumbering

import (
	"context"
	"errors"
	"fmt"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber/docnumberpg"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber/mastercode"
)

// Components 是编号组件在一个进程里的那一套：同一份类型汇总、同一本规则册，加扰密钥也从这本册的存储里读。
type Components struct {
	Master *mastercode.Service
	// Registrations 是包进事务的规则册登记：规则册的写口无事务即拒，登记口与受控登记口都经它写。
	Registrations Registrations
	// Reader 答规则册的读与预览，不读也不占序列。
	Reader *docnumber.Reader
	// Assigner 是取号编排。开立单据的上下文经自己的消费侧端口接它，在开立事务的 ctx 里调；收到撞号或错误必须让取过的
	// 流水不提交：回滚开立事务，或在取号那一步包保存点只退号（见 docnumber.NumberingRuleCollision）。
	Assigner *docnumber.Assigner
}

// Build 在 db 上装编号组件。规则册、序列与开立事务接在同一个 *bentopg.DB 上：框架按 DB 认事务归属，换一个 DB
// 构造的序列存储在开立事务里会被拒。各取号进程启动时调它，装不起来（声明不合规、序列存储构造失败）就带原因退出，
// 而不是等第一张单据开立。
//
// 加扰密钥不从外面交进来：它由租户在页面上生成、存在规则册旁边，登记、预览与取号都读同一处。各进程因此不必各读一份
// 配置，也不必为了一把新密钥重启。
func Build(db *bentopg.DB) (Components, error) {
	if db == nil {
		return Components{}, errors.New("document numbering: build needs a db")
	}
	catalogue, err := Catalogue()
	if err != nil {
		return Components{}, fmt.Errorf("document numbering: aggregate type declarations: %w", err)
	}
	store, err := docnumberpg.NewStore(db)
	if err != nil {
		return Components{}, err
	}
	sequences, err := docnumberpg.NewSequences(db)
	if err != nil {
		return Components{}, err
	}
	master, err := mastercode.New(db, sequences)
	if err != nil {
		return Components{}, err
	}
	clock := serverClock{}
	registrar, err := docnumber.NewRegistrar(docnumber.RegistrarDeps{Catalogue: catalogue, Book: store, Secrets: store, Clock: clock})
	if err != nil {
		return Components{}, err
	}
	secrets, err := docnumber.NewSecretGenerator(docnumber.SecretGeneratorDeps{Book: store, Clock: clock})
	if err != nil {
		return Components{}, err
	}
	reader, err := docnumber.NewReader(docnumber.ReaderDeps{Catalogue: catalogue, Book: store, Series: store, Secrets: store, Clock: clock})
	if err != nil {
		return Components{}, err
	}
	assigner, err := docnumber.NewAssigner(docnumber.AssignerDeps{
		Catalogue: catalogue, Book: store, Sequences: sequences, Series: store, Transactions: store, Secrets: store, Clock: clock,
	})
	if err != nil {
		return Components{}, err
	}
	return Components{
		Master:        master.Service(),
		Registrations: Registrations{transactor: db.Transactor(), inner: registrar, secrets: secrets, store: store, reader: reader},
		Reader:        reader,
		Assigner:      assigner,
	}, nil
}

// serverClock 是服务端时钟：登记时刻与取号时刻都取它，不取载荷声明的时刻（ADR-0355 决定七）。
type serverClock struct{}

func (serverClock) Now() time.Time { return time.Now().UTC() }

// Registrations 把一次规则册登记或加扰密钥生成包进一笔事务；编排返回 error 时整笔回滚。
type Registrations struct {
	store      *docnumberpg.Store
	reader     *docnumber.Reader
	transactor bentoapp.Transactor
	inner      *docnumber.Registrar
	secrets    *docnumber.SecretGenerator
}

func (registrations Registrations) RegisterRule(ctx context.Context, command docnumber.RegisterRuleCommand) (docnumber.RuleRegistration, error) {
	if registrations.inner == nil {
		return docnumber.RuleRegistration{}, errors.New("document numbering: registrations are not built")
	}
	var result docnumber.RuleRegistration
	err := registrations.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		if err := registrations.store.LockChanges(txCtx, command.Tenant); err != nil {
			return err
		}
		at, err := registrations.reader.ReviewChange(txCtx, command.Tenant, command.Change, command.EffectiveFrom)
		if err != nil {
			return err
		}
		if command.Change.Withdraw {
			if command.RegisteredBy == "" || command.Tenant == "" || command.Type == "" {
				return docnumber.ErrChangeInvalid
			}
			result.Outcome = docnumber.VersionWithdrawn
			return registrations.store.Withdraw(txCtx, command.Tenant, command.Type, at, command.RegisteredBy, command.Change.Reason)
		}
		if err = registrations.reader.VerifyRule(txCtx, command); err != nil {
			return err
		}
		command.EffectiveFrom = at
		handled, err := registrations.inner.RegisterRule(txCtx, command)
		result = handled
		return err
	})
	if err != nil {
		return docnumber.RuleRegistration{}, err
	}
	return result, nil
}

func (registrations Registrations) RegisterTimeZone(ctx context.Context, command docnumber.RegisterTimeZoneCommand) (docnumber.TimeZoneRegistration, error) {
	if registrations.inner == nil {
		return docnumber.TimeZoneRegistration{}, errors.New("document numbering: registrations are not built")
	}
	var result docnumber.TimeZoneRegistration
	err := registrations.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		if err := registrations.store.LockChanges(txCtx, command.Tenant); err != nil {
			return err
		}
		at, err := registrations.reader.ReviewChange(txCtx, command.Tenant, command.Change, command.EffectiveFrom)
		if err != nil {
			return err
		}
		if command.Change.Withdraw {
			if command.RegisteredBy == "" || command.Tenant == "" {
				return docnumber.ErrChangeInvalid
			}
			result.Outcome = docnumber.VersionWithdrawn
			return registrations.store.Withdraw(txCtx, command.Tenant, "", at, command.RegisteredBy, command.Change.Reason)
		}
		command.EffectiveFrom = at
		handled, err := registrations.inner.RegisterTimeZone(txCtx, command)
		result = handled
		return err
	})
	if err != nil {
		return docnumber.TimeZoneRegistration{}, err
	}
	return result, nil
}

// GenerateScrambleSecret 给租户生成加扰密钥，落在一笔事务里。已经有一把时答已存在，那一把不换。
func (registrations Registrations) GenerateScrambleSecret(ctx context.Context, command docnumber.GenerateScrambleSecretCommand) (docnumber.SecretGeneration, error) {
	if registrations.secrets == nil {
		return docnumber.SecretGeneration{}, errors.New("document numbering: registrations are not built")
	}
	var result docnumber.SecretGeneration
	err := registrations.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, err := registrations.secrets.Generate(txCtx, command)
		result = handled
		return err
	})
	if err != nil {
		return docnumber.SecretGeneration{}, err
	}
	return result, nil
}
