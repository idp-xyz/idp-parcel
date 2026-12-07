package docnumber

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// 加扰密钥由租户自己在「设置 → 单据编号」页上生成，存在租户库的规则册旁边，不由部署方在实例配置里给（用户 2026-12-03 定）。
// 三条产品策略：
//
//   - 密钥由服务端出随机值，不收人填的：人起的密钥短、可猜，而加扰要防的正是拿到几个号的人离线试出密钥、反推业务量。
//   - 一个租户至多一把，落了不换、不删。换密钥等于换了一张置换表，新号与旧密钥下已出的号落在同一段取值里；撞上的由取号
//     编排跳过，跳掉的每一个都是空号。
//   - 没有任何口交回密钥本身：读口只答有没有、谁在什么时刻生成的。密钥只在取号渲染时从库里读出来用。
//
// 没生成就是没有——不是「用一把默认密钥」：用加扰的模板登记即拒（ADR-0355 决定五）。

// RetiredScrambleSecretsFileEnv 是放加扰密钥文件路径的那一项实例配置，本产品不读它。仍设着它的部署在启动时带原因退出
// （RejectRetiredScrambleSecretsFile）：悄悄不读的话，凭那份文件登记过的加扰模板要到开立那一刻才失败。
const RetiredScrambleSecretsFileEnv = "IDP_PARCEL_DOCUMENT_NUMBER_SCRAMBLE_SECRETS_FILE"

// minScrambleSecretLength 是产品策略：密钥驱动平台的 Feistel 轮函数（keyed SHA-256），短到能被穷举时加扰就只剩
// 形式——拿到几个号的人可以离线试出密钥、反推业务量，而加扰要防的正是这个（ADR-0355 越权风险点 2）。
const minScrambleSecretLength = 32

// scrambleSecretBytes 是生成密钥时取的随机字节数；编码后 43 个字符，过 minScrambleSecretLength。
const scrambleSecretBytes = 32

// ErrScrambleSecretNotConfigured 表示模板用了加扰流水，而该租户还没有生成加扰密钥。
var ErrScrambleSecretNotConfigured = errors.New("document numbering: scramble secret is not configured for this tenant")

// ErrRetiredScrambleSecretsFile 表示部署仍设着已停用的密钥文件配置项。
var ErrRetiredScrambleSecretsFile = errors.New("document numbering: the scramble secrets file setting is retired")

// ScrambleSecretStanding 答一个租户的加扰密钥此刻的状态：有没有、谁在什么时刻生成的。不带密钥本身。
type ScrambleSecretStanding struct {
	Established  bool
	RegisteredBy string
	RegisteredAt time.Time
}

// ScrambleSecrets 是加扰密钥的读端口。
type ScrambleSecrets interface {
	// ScrambleSecret 交回租户的密钥，只给取号渲染用；没生成答 false。
	ScrambleSecret(ctx context.Context, tenant string) (secret string, established bool, err error)
	// ScrambleSecretStanding 答租户有没有密钥与登记事实，不交密钥。登记、预览与读口只问这一格。
	ScrambleSecretStanding(ctx context.Context, tenant string) (ScrambleSecretStanding, error)
}

// ScrambleSecretBook 是加扰密钥的存储端口：一个租户至多一把，落了不换。
type ScrambleSecretBook interface {
	ScrambleSecrets
	// EstablishScrambleSecret 落这个租户的密钥。已有一把时不落，交回在册那一把的登记事实与 false。
	EstablishScrambleSecret(ctx context.Context, tenant, secret, registeredBy string, registeredAt time.Time) (standing ScrambleSecretStanding, established bool, err error)
}

// SecretTable 是内存里的一张租户密钥表，给不接规则册存储的地方用：单元测试，以及自己搭取号编排、又不出加扰号的装配。
// 零值即一个租户都没有。它没有登记事实可答，只答有没有。
type SecretTable map[string]string

var _ ScrambleSecrets = SecretTable(nil)

func (table SecretTable) ScrambleSecret(_ context.Context, tenant string) (string, bool, error) {
	secret, found := table[tenant]
	return secret, found && secret != "", nil
}

func (table SecretTable) ScrambleSecretStanding(_ context.Context, tenant string) (ScrambleSecretStanding, error) {
	return ScrambleSecretStanding{Established: table[tenant] != ""}, nil
}

// RejectRetiredScrambleSecretsFile 在启动时查已停用的密钥文件配置项：还设着就交回错误，进程带原因退出。读取方式由调用方
// 注入，本包不碰进程环境。
func RejectRetiredScrambleSecretsFile(getenv func(string) string) error {
	if strings.TrimSpace(getenv(RetiredScrambleSecretsFileEnv)) == "" {
		return nil
	}
	return fmt.Errorf("%w: %s is no longer read; each tenant now generates its own scramble secret on the document numbering page and it is kept in the tenant database. Unset the variable",
		ErrRetiredScrambleSecretsFile, RetiredScrambleSecretsFileEnv)
}

// RandomScrambleSecret 出一把新密钥：密码学随机字节，编成不带填充的 URL 安全 base64。
func RandomScrambleSecret() (string, error) {
	raw := make([]byte, scrambleSecretBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("document numbering: draw scramble secret: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

// SecretGenerationOutcome 是一次生成形成的答案。
type SecretGenerationOutcome string

const (
	// ScrambleSecretGenerated：这一次落了一把新密钥。
	ScrambleSecretGenerated SecretGenerationOutcome = "SCRAMBLE_SECRET_GENERATED"
	// ScrambleSecretExisting：这个租户已经有一把，什么也没变。
	ScrambleSecretExisting SecretGenerationOutcome = "SCRAMBLE_SECRET_EXISTING"
)

// SecretGeneration 是生成的答案：Standing 是答案所指那一把的登记事实（新落的或已在册的）。
type SecretGeneration struct {
	Outcome  SecretGenerationOutcome
	Standing ScrambleSecretStanding
}

// GenerateScrambleSecretCommand 给一个租户生成加扰密钥。RegisteredBy 是登记人，写法同规则版本登记。
type GenerateScrambleSecretCommand struct {
	Tenant       string
	RegisteredBy string
}

// SecretGeneratorDeps 是生成编排的依赖。
type SecretGeneratorDeps struct {
	Book  ScrambleSecretBook
	Clock Clock
	// NewSecret 出一把新密钥；留空取 RandomScrambleSecret。测试注入定值。
	NewSecret func() (string, error)
}

// SecretGenerator 是加扰密钥的生成编排。写册要在一笔事务里，事务边界归装配点。
type SecretGenerator struct {
	book      ScrambleSecretBook
	clock     Clock
	newSecret func() (string, error)
}

func NewSecretGenerator(deps SecretGeneratorDeps) (*SecretGenerator, error) {
	if deps.Book == nil || deps.Clock == nil {
		return nil, errors.New("document numbering: secret generator needs a scramble secret book and a clock")
	}
	newSecret := deps.NewSecret
	if newSecret == nil {
		newSecret = RandomScrambleSecret
	}
	return &SecretGenerator{book: deps.Book, clock: deps.Clock, newSecret: newSecret}, nil
}

// Generate 给租户生成加扰密钥。已经有一把时答已存在、不换：先出随机值再去落，落不上的那一把随调用返回丢掉，没有任何地方记它。
func (generator *SecretGenerator) Generate(ctx context.Context, command GenerateScrambleSecretCommand) (SecretGeneration, error) {
	switch {
	case strings.TrimSpace(command.Tenant) == "":
		return SecretGeneration{}, fmt.Errorf("%w: %w: tenant", ErrRegistrationRejected, ErrRegistrationIncomplete)
	case strings.TrimSpace(command.RegisteredBy) == "":
		return SecretGeneration{}, fmt.Errorf("%w: %w: registered by", ErrRegistrationRejected, ErrRegistrationIncomplete)
	}
	secret, err := generator.newSecret()
	if err != nil {
		return SecretGeneration{}, err
	}
	if utf8.RuneCountInString(secret) < minScrambleSecretLength {
		return SecretGeneration{}, fmt.Errorf("document numbering: the drawn scramble secret is shorter than %d characters", minScrambleSecretLength)
	}
	standing, established, err := generator.book.EstablishScrambleSecret(ctx, command.Tenant, secret, command.RegisteredBy, storedInstant(generator.clock.Now()))
	if err != nil {
		return SecretGeneration{}, fmt.Errorf("document numbering: establish scramble secret: %w", err)
	}
	if established {
		return SecretGeneration{Outcome: ScrambleSecretGenerated, Standing: standing}, nil
	}
	return SecretGeneration{Outcome: ScrambleSecretExisting, Standing: standing}, nil
}
