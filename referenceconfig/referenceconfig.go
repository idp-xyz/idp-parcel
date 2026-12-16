// Package referenceconfig 拥有随产品版本发布的参考配置（ADR-0147）：判断方法与公开标准的实例数据，
// 租户显式采用才生效（ADR-0146 决定三）。
//
// 放在仓库根而不是某个上下文包里，理由同 migrations：它是随产品版本发布的数据，`//go:embed` 取不到
// 包目录之外的文件；不可改写的发布清单与引用串的解析也因此只有一处。本包只管「有哪几版、原文是什么、
// 依据格里怎么引」，原文的形状与领域构造门归采用它的那本登记册的入口。
package referenceconfig

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// 嵌入清单列上下文目录；新上下文的首份参考配置与本行、发布清单同一笔提交落——引用一个尚无文件的
// 目录会让干净检出编译不过，与 migrations 的嵌入行同一条纪律。
//
//go:embed all:party-commercial
//go:embed all:parcel-shipment
//go:embed all:network-routing
//go:embed all:visibility-exception
var assets embed.FS

var (
	ErrInvalidReference    = errors.New("reference configuration: invalid reference")
	ErrNotReleased         = errors.New("reference configuration: not released")
	ErrAlteredAfterRelease = errors.New("reference configuration: content differs from its released digest")
)

// citationShapeVersion 是引用串自身的形状版本（ADR-0147 决定三），与引用之间以冒号相接——写法同摘要串的
// `PSC-1`、`PCC-1`。串里要多带一格时换 REFCFG-2，旧串照旧可读。
const citationShapeVersion = "REFCFG-1"

// 标识恰三段：上下文 / 目录 / 键。上下文与目录是小写短横线名；键取该目录的自然键（如国家 / 地区码），
// 允许大写。
var identifierShape = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$`)

// 版本从 1 起、不带前导零：同一版只有一种写法，依据格里才不会出现两串指同一份原文。
var versionShape = regexp.MustCompile(`^[1-9][0-9]*$`)

type release struct {
	identifier string
	version    int
	digest     string
}

// releases 是发布清单：每一版原文的 sha256。进 main 即发布，此后那份文件一字不改；更正或扩充另立
// 新版本，并在此加一行。
var releases = []release{
	{"party-commercial/registration-number-types/CN", 1, "46087f2adfc18dc277d4dc534c2254663de5e13f8415cc8b180a553cb0fa300c"},
	{"party-commercial/registration-number-types/SG", 1, "928d06b9ee6b96ded103aad5bc636c5e40e408a2620e67b026811cd0bb96767c"},
	{"parcel-shipment/as-of-semantics/submission-receipt", 1, "299a3e122322e3b44bef185ee42fd3a97991942efd866cf731f9d2493d6764b2"},
	{"network-routing/network-catalog/SYN-CN-SG", 1, "ad25370891505b9f5a11615f7206ed73539ca65f96e764da31daca7b5f0f05e5"},
	// ADR-0376 决定一：专线型 FBA 头程的提交条件，服务产品的接单规则包以 CROSS_FIELD_CONDITION 引用；构造门是小包托运消费侧
	// 适配器的 SubmissionConditionsOf，已发布的每一版由它的测试逐版过一遍。
	{"parcel-shipment/submission-conditions/FBA-HEADHAUL", 1, "4d98c30c301fbaf831545b45f155787d2dc8c47099143c818f5b6951ff6c6d21"},
	// 直发小包的提交条件：建单就要收件人、地址、毛重与货物明细（dox/decisions.md「寄收件人资料」）。引用与过门的办法同上一行。
	{"parcel-shipment/submission-conditions/DIRECT-PARCEL", 1, "b367c1cb3e41f7fceb8a3c7b047867489e21177507cd4dbc2ad82601b66ebfb0"},
	// ADR-0359 决定二：注册号类型参考表——CN、SG 各出第 2 版增列资料层类型，另加 HK、US、GB、JP 与欧盟各成员国；
	// 只收公开规范有明确格式的类型，其余不随附、不猜。
	{"party-commercial/registration-number-types/AT", 1, "04edd2c49a01c8164d29a4f9e2c2c2273ef59edea857d2ae3480cc7cb7be11ca"},
	{"party-commercial/registration-number-types/BE", 1, "573883e3f3172c326c5bfe9b0bc4cf056f0c3241895f43914fa1513acb8f4b9c"},
	{"party-commercial/registration-number-types/BG", 1, "7431934e0b3b87bbaecf89f201fab28fbb3bb7b0a626527272815869b77add06"},
	{"party-commercial/registration-number-types/CN", 2, "92501c67bd5c1530a47f2f56456169661c2c3d8e4fae490cebc4550a5820f52e"},
	{"party-commercial/registration-number-types/CY", 1, "717735ad181b1d1edc258a699b96d45445e693d811a192507d62aab69d38c990"},
	{"party-commercial/registration-number-types/CZ", 1, "5e84c137dfef774f8df115fcca0d71ea7b39a9bfca55652c465145278d05e12d"},
	{"party-commercial/registration-number-types/DE", 1, "91b7b714cdffd8bbcc881d66ffe1c04a8a2c81dba43852227d8aea8e9a8c0475"},
	{"party-commercial/registration-number-types/DK", 1, "b91c7370f98cb291e363629227b5502e66629f17138fd195cf9e2344b5e815d5"},
	{"party-commercial/registration-number-types/EE", 1, "7c4395e4e1c9641a4b82b2956ab1a99bd557bd491f147e5374a2e39243805856"},
	{"party-commercial/registration-number-types/ES", 1, "e859fd5660e4a02bfbb51c2c6b59d675ef9b44519f7057fc377c7e0eb1984abd"},
	{"party-commercial/registration-number-types/FI", 1, "d68942b072f528185d4192dfda59f212255e098446edb33fffbde649c2cfe06e"},
	{"party-commercial/registration-number-types/FR", 1, "954cffdfd334cb81f7d02ef60ce51f12e825993ef0faef48130f4e635b7eeac1"},
	{"party-commercial/registration-number-types/GB", 1, "48eb42b90c3593e336212239c1a93b6f0d94f0ae35bec5f1d4d764f8f179cf9a"},
	{"party-commercial/registration-number-types/GR", 1, "2bb4e2284a4953a48626fb29d9a7f77fa2b1086f4cf50615aa3c3c205a462a0a"},
	{"party-commercial/registration-number-types/HK", 1, "b7042da531096674ab9d16b3c3246ae60b4b048a7f2a403e021a072310e3f15a"},
	{"party-commercial/registration-number-types/HR", 1, "16a51ef26045903a96a782f6512d8a9cf6c8f862b9143cc14d05c4157878495d"},
	{"party-commercial/registration-number-types/HU", 1, "d3fd20863261a41f9131f96b5be70facfc2a6ec3d758fbb319cf6ce0befdde96"},
	{"party-commercial/registration-number-types/IE", 1, "7dc4f202ecac82d464b05e36c4a7a765c95b987cd39a331e6bcbaf3ea9863156"},
	{"party-commercial/registration-number-types/IT", 1, "17811a72ebc0c01193d506b52ab0a6e449919f15a7fc43e82e7b909a2d394f37"},
	{"party-commercial/registration-number-types/JP", 1, "2c9a4291cdc742527d5b7e16b9923974b25b68cd5d3d594383a6af19159a3502"},
	{"party-commercial/registration-number-types/LT", 1, "82c82a01bdc13fac4b1e4fe8f6fb9bbc7e12c537b070cfe313cb1d2d2d49bd0d"},
	{"party-commercial/registration-number-types/LU", 1, "aef754a0dd6912fbd723e5110077551c7a462327ec5ca3d040c7b020227c7c9d"},
	{"party-commercial/registration-number-types/LV", 1, "91b0d2a9c9c89f4195632a7e1ec725471e7ef1ad6ccbff2019eb662bcfedb082"},
	{"party-commercial/registration-number-types/MT", 1, "6334b86659df6bc8893e77d8e3fd50ed78c320801bf3e9a5c5e3461a605573af"},
	{"party-commercial/registration-number-types/NL", 1, "48adba399146b10e38d9c5f93874e646e25e99304526bd361d105f0a9e32f119"},
	{"party-commercial/registration-number-types/PL", 1, "b59007e8a74b3ccaff3383742d04e45dbe867896671426905a86d2d400f1eb2d"},
	{"party-commercial/registration-number-types/PT", 1, "4c0b2b574bfd97dfe78687ff7d9f4556e2254a698ca00226bafee8a462d26837"},
	{"party-commercial/registration-number-types/RO", 1, "c33ba851a26a35c6e1c35f44a7e6db99c79aa6d13a0bf3cf6eceffca70898788"},
	{"party-commercial/registration-number-types/SE", 1, "cead42802ad9ca707ecc6a51efa2f46257a6e92caeacdbe3345c20c82de8363b"},
	{"party-commercial/registration-number-types/SG", 2, "235b56ddb10764278f4a15bba62490b6eca80c5aeb68326e8aa9ca983954ee28"},
	{"party-commercial/registration-number-types/SI", 1, "8cad3f39e10b99059f001045ca303b5bcb8eae5ba1c919f0b4a24d6e08cf9e30"},
	{"party-commercial/registration-number-types/SK", 1, "b891afd0b84686f937c7022cfbfe5a328cc6c79bed9e01c54f0e394b2b5d9f10"},
	{"party-commercial/registration-number-types/US", 1, "42ca69905eb38616291c5f0fbebefd7a4093ee0ae89bff02d3b3187aee81cae8"},
	// 注册号类型的校验位：CN 第 3 版给统一社会信用代码、JP 第 2 版给法人番号点名校验位算法（算法在参与方与商业
	// 领域的 RegistrationNumberCheckDigit），格式与其余类型同前一版。
	{"party-commercial/registration-number-types/CN", 3, "c50c32aa9511277f5129c3c1911ae59b2d17ae8d6bbeb99c5adcf23246079ea6"},
	{"party-commercial/registration-number-types/JP", 2, "2cfd2aab6689da5b003b69cb60b97bad417f26ecbe954070d0a9d8e4f86ffa00"},
	{"party-commercial/registration-number-types/AT", 2, "63eb0351bf4c3928fae53f78642c93436b1acc3b7837fd0ffcbaa809f0709739"},
	{"party-commercial/registration-number-types/BE", 2, "4a435e91b35c2d7d1ffa792bfe8b8b37906a9a9f4ab410387fb4b3882403a93b"},
	{"party-commercial/registration-number-types/BG", 2, "6d313464f5403cff8b5ebb917bbcad90fb5db22f0fab5cca4c72a0be2659a774"},
	{"party-commercial/registration-number-types/CN", 4, "d18bbe627ef91a7fc7b5307e915204f290136c6659f439b32e7a5a9a32ec3fea"},
	{"party-commercial/registration-number-types/CY", 2, "4c02f45124fbe66a88be66dd4aed59a52d3a782fd395f41947f2c126d4ea4b97"},
	{"party-commercial/registration-number-types/CZ", 2, "20c1882fb974b319470a19c312d9fc3e167c2290f1fa1d5c5a4c7ca0fca03baf"},
	{"party-commercial/registration-number-types/DE", 2, "e0024aac3aed4aa57c01d79a8363667577a86187f4b9c435b1ded50d2e5743c0"},
	{"party-commercial/registration-number-types/DK", 2, "45a42fa37e269cf9ab521c4c6d2ae9c8af946f3fd711a6b8663894a82aa89966"},
	{"party-commercial/registration-number-types/EE", 2, "74af3c12d3e39826bd9feedbb123f68fd64ff051ec49b5d248bd9256af7660b0"},
	{"party-commercial/registration-number-types/ES", 2, "9d44c3e7a38b80521e2019d9dfc2e934a6bc36ba53684ed15e010e674145a635"},
	{"party-commercial/registration-number-types/FI", 2, "8633368bd7de26979266846a47255d3e9027df4604a9fcfa0a6fbbec4d60d518"},
	{"party-commercial/registration-number-types/FR", 2, "b078acf19e5a95b9b0bc5f7a63d92998527b8592db266f2d552c3ed5d7782fb6"},
	{"party-commercial/registration-number-types/GB", 2, "0340ae3e1ea459a76bd1e5b5e6c51d184a9ee6361d662e015bdfd362bb4929d0"},
	{"party-commercial/registration-number-types/GR", 2, "cc62d222e0b78cd486481646eb543f00fdc079e00af9cd1eb9956d9d71f26913"},
	{"party-commercial/registration-number-types/HK", 2, "629d34eb145a2909d820744299ddda93fed43a92fd40228551c26b117f1db105"},
	{"party-commercial/registration-number-types/HR", 2, "18d3f193043964ec1c738ee4e02b5be299b6b1df174bc2f66d21a55feef922d8"},
	{"party-commercial/registration-number-types/HU", 2, "f428535cafb4306d9b4f8c31ed15008df38ded81780db8b86cf9609010f6ebca"},
	{"party-commercial/registration-number-types/IE", 2, "05eb5ce0e1513ec84e5428f0a22408440f0d2cd7953dfa08effc141d2982f420"},
	{"party-commercial/registration-number-types/IT", 2, "15034676d2ac0d1ffad9024cb316441004c2efbd0d4b170d37a146bfd7ce450d"},
	{"party-commercial/registration-number-types/LT", 2, "d3bb6a3495ad198f5c6d00932bd7ddb6cff3f712aac16e6758c722bf478daf3e"},
	{"party-commercial/registration-number-types/LU", 2, "bbc520586fe38c48a49362dc0343cafa25350382a55831dfae5f8cc7068abd62"},
	{"party-commercial/registration-number-types/LV", 2, "d50dba843755ae105113f6d4ec4186fed19b4f0b1a9a96f18f89316a90b1c77e"},
	{"party-commercial/registration-number-types/MT", 2, "fad0bd85cfcf3856b5df4d31056fe3d842bc0f9d287e6a2ca567439e4abdb8e1"},
	{"party-commercial/registration-number-types/NL", 2, "7ce041df7f55e0081a091616fbbf11a548c2018e12b288d6f5c4207614fe2398"},
	{"party-commercial/registration-number-types/PL", 2, "abf2bea3ef933360638eb325dc4f295e09a43f6334db1333e1e5523fd40425be"},
	{"party-commercial/registration-number-types/PT", 2, "2beef37e6989a308c4a4dd5b27230bfbb2afb1db229512fd9f417691b5d37b8d"},
	{"party-commercial/registration-number-types/RO", 2, "69ded42043826c2dea0adb7ff266003bdd4bf364a521b787d8af30c2049a9ba7"},
	{"party-commercial/registration-number-types/SE", 2, "44c613ebaa7281e9b1555310c719ca79ce89de14f43d00bca5084ad46ea40ef6"},
	{"party-commercial/registration-number-types/SG", 3, "ff0c6f093e6df66c04958166954e4bedc9169f466d45a338443a608e6c157779"},
	{"party-commercial/registration-number-types/SI", 2, "f515fd9355d7e97044fedb874865fc563d944e1d6643657acb8a37bbb349777e"},
	{"party-commercial/registration-number-types/SK", 2, "ad865ce353e09a80d78b211b39b9113a07f4b866131c0b24697dd58b3a27dcbc"},
	// 产品模板：给某一类服务产品起草接单规则包的起点，只装与租户无关的部分（服务形态、引哪一版提交条件、适用的校验组、
	// 时点语义）。构造门是参与方与商业登记入口的 productTemplateFrom，已发布的每一版由它的测试逐版过一遍。
	{"party-commercial/product-templates/DIRECT-PARCEL", 1, "b70f2f583432bd30b12b1a6f41dd8d5bc2bec810199098b958615191e5b3624a"},
	{"party-commercial/product-templates/FBA-HEADHAUL", 1, "c3610b9f091924f10fc26f6d616040f8497906f630ef6a5c97dbf2af9eb9eb56"},
	// 交付条件三格的候选：交付方式、收件范围规则、交付证明规则，服务产品与客户合同的交付条件引用它们，登记签收时也从同一份
	// 方式里选。只是候选，租户照样可以写自己的说法。
	{"party-commercial/delivery-methods/IN-PERSON", 1, "d47a5e7d1d17c61c5d35f4fecbe6a49982b88f1933eee2cd5213dd392901f292"},
	{"party-commercial/delivery-methods/NEIGHBOUR", 1, "a951e474af794eb04af948a4f270781b958afe7f89f1c6bb2da3f9873bdd5d59"},
	{"party-commercial/delivery-methods/SAFE-DROP", 1, "9b240f35a4a989f360f8ca3b572aab51628a8e5cb2988738104162706c11c60c"},
	{"party-commercial/delivery-methods/PARCEL-LOCKER", 1, "13e84e3c926a6126aa9bdb67b6e27cbdd936edf11af6d8b1ca73a7d36f228686"},
	{"party-commercial/delivery-methods/PICKUP-POINT", 1, "fb2ed3f2399e59cfb0ff062285c8abf321a997b8bbe7e4c06624a9f3725022cb"},
	{"party-commercial/recipient-scope-rules/NAMED-RECIPIENT", 1, "f43a3efb5996baee4d5a6b33af2d9c12919e4ade895c6cad1034736f7a568106"},
	{"party-commercial/recipient-scope-rules/RECIPIENT-OR-AUTHORIZED", 1, "a40c9fa308dc55c85cfed3966ed3d7ece86d6942888d2f367352e19b67cf85e1"},
	{"party-commercial/recipient-scope-rules/ANYONE-AT-ADDRESS", 1, "2729f4ac0b9f65c556321ec166d9e2e768f85c80a4d3af299b8a63174e65145f"},
	{"party-commercial/recipient-scope-rules/NO-ATTENDANCE-REQUIRED", 1, "e4c3c27a14a811d428add5f7d4840d328f5210ef7637baacd3580924e411511e"},
	{"party-commercial/proof-of-delivery-rules/SIGNATURE", 1, "74bc2fa98ec438cc5eafd98f79920e115b5a4e4e1ed1e86425e666830d69d8de"},
	{"party-commercial/proof-of-delivery-rules/PHOTO", 1, "70dc2dad6f55ff13f7f9f7cd992aa6ccd9cc491197502e7a66b5bd85b3025d48"},
	{"party-commercial/proof-of-delivery-rules/SIGNATURE-AND-PHOTO", 1, "02a51f529a2fdf3b9ab7ad9d9e065dddcc6911e8a2ac1b464f8f7ada96dace8a"},
	{"party-commercial/proof-of-delivery-rules/SIGNATURE-OR-PHOTO", 1, "46071ff441a1236837b57f24d9ad17575edca638c6a2ac25def39faa8fc39db7"},
	{"party-commercial/proof-of-delivery-rules/PASSCODE", 1, "9dce8142073a1b548fc80dd3aaa99441096be132fc6f7f13a77341f041dcdf69"},
	// 索赔期限的起算事件，按期限种类分三个目录：一种期限只从它自己那一目录里选。时刻怎么取归可见性与异常的
	// ClaimStartEventCited 与折算，参与方与商业的 ClaimDeadlineRule.Computable 只核引用落在哪个目录。新增一个起算事件要
	// 先有折算、再列在这里，列了而折不出的那一条会让租户发布一条算不出截止日的规则。
	{"visibility-exception/first-claim-start-events/DELIVERED", 1, "8b5e33508b1b8f779aaf0f7171e516baf5f229f1b31a182658f4665dd9e4584a"},
	{"visibility-exception/first-claim-start-events/RECEIVED", 1, "b943d977aab2ebb26fc3687fe8b1a4aa50387a012ad2119f261ca8e40b3b70be"},
	{"visibility-exception/first-claim-start-events/ORDER-ACCEPTED", 1, "a1bbbc864021f99fdd8af387c540b5141b7ab45fa000e34c327aa99aaedbdb68"},
	{"visibility-exception/material-supplement-start-events/SUPPLEMENT-REQUESTED", 1, "43c234678672908426f18d6bbb7dc1dcf392c55ad741fc205ec058f8e494169f"},
	{"visibility-exception/conclusion-review-start-events/CONCLUSION-FORMED", 1, "2977bbec9bce6760c9f423016067bdb8a96dcb2a6629a7048c1ee61ecc68655b"},
	// 索赔材料的候选：客户服务规则的最低材料与材料收讫两处引同一份，编码才对得上。只是候选，租户照样可以写自己的编码。
	{"visibility-exception/claim-materials/CLAIM-LETTER", 1, "aece364806ef762f863a812d083f2b29dad0d823d3a2f8d2a7c50b7949ff0394"},
	{"visibility-exception/claim-materials/COMMERCIAL-INVOICE", 1, "d476d73db4558a0891a9dadb38f256676091acde66a3f48e746fec580881c537"},
	{"visibility-exception/claim-materials/PROOF-OF-VALUE", 1, "2d83e51511b285a04822287e1a3b0862463268a17be507b5dbb0729cfaab52e1"},
	{"visibility-exception/claim-materials/DAMAGE-PHOTOS", 1, "ea5e2d10afecce32c8db6dc327f8434be420f229048a50bbe718ca2b84340fc8"},
	{"visibility-exception/claim-materials/NON-RECEIPT-STATEMENT", 1, "33349071286c99c3ecbfe22307643831206b808ca37bf074fa238e96f44401a7"},
	{"visibility-exception/claim-materials/LOSS-ESTIMATE", 1, "931e18bfeb80827658dbe0954a9d8c6497f8eaed92c8f3db383f4e459f7a771c"},
}

// Reference 指名一份参考配置的一个版本。
type Reference struct {
	identifier string
	version    int
}

func NewReference(identifier string, version int) (Reference, error) {
	if !identifierShape.MatchString(identifier) || version < 1 {
		return Reference{}, fmt.Errorf("%w: %q@%d", ErrInvalidReference, identifier, version)
	}
	return Reference{identifier: identifier, version: version}, nil
}

// ParseReference 读「标识@版本」。
func ParseReference(text string) (Reference, error) {
	identifier, version, found := strings.Cut(text, "@")
	if !found || !versionShape.MatchString(version) {
		return Reference{}, fmt.Errorf("%w: %q", ErrInvalidReference, text)
	}
	number, err := strconv.Atoi(version)
	if err != nil {
		return Reference{}, fmt.Errorf("%w: %q", ErrInvalidReference, text)
	}
	return NewReference(identifier, number)
}

// ParseCitation 从依据格反解引用串。不带前缀或形状不对的串答 false：依据格里别的依据照旧是别的依据，
// 不当成一次坏掉的采用。
func ParseCitation(text string) (Reference, bool) {
	rest, found := strings.CutPrefix(text, citationShapeVersion+":")
	if !found {
		return Reference{}, false
	}
	reference, err := ParseReference(rest)
	if err != nil {
		return Reference{}, false
	}
	return reference, true
}

// OpenCitation 处理声称是引用的串。不带前缀答 claimed=false，调用方当不透明值。
// 带前缀但形状不对，或该版未发布，claimed=true 且 err 非空：登记必须拒，不能当成另一个不透明串。
func OpenCitation(text string) (Reference, bool, error) {
	if !strings.HasPrefix(text, citationShapeVersion+":") {
		return Reference{}, false, nil
	}
	reference, ok := ParseCitation(text)
	if !ok {
		return Reference{}, true, fmt.Errorf("%w: %q", ErrInvalidReference, text)
	}
	if _, err := Open(reference); err != nil {
		return Reference{}, true, err
	}
	return reference, true, nil
}

func (reference Reference) Identifier() string {
	return reference.identifier
}

func (reference Reference) Version() int {
	return reference.version
}

func (reference Reference) String() string {
	return reference.identifier + "@" + strconv.Itoa(reference.version)
}

// Citation 交回写进登记依据格的引用串。
func (reference Reference) Citation() string {
	return citationShapeVersion + ":" + reference.String()
}

// Open 交回一份已发布参考配置的原文。未发布答 ErrNotReleased；原文与发布时的摘要不符答
// ErrAlteredAfterRelease——已采用的租户引的是发布时那一版，改过的原文不能冒它的名。
func Open(reference Reference) ([]byte, error) {
	for _, entry := range releases {
		if entry.identifier != reference.identifier || entry.version != reference.version {
			continue
		}
		raw, err := assets.ReadFile(reference.String() + ".json")
		if err != nil {
			return nil, fmt.Errorf("%w: %s: %v", ErrNotReleased, reference, err)
		}
		sum := sha256.Sum256(raw)
		if hex.EncodeToString(sum[:]) != entry.digest {
			return nil, fmt.Errorf("%w: %s", ErrAlteredAfterRelease, reference)
		}
		return raw, nil
	}
	return nil, fmt.Errorf("%w: %s", ErrNotReleased, reference)
}

// Released 按标识、版本列出全部已发布版本。
func Released() []Reference {
	references := make([]Reference, 0, len(releases))
	for _, entry := range releases {
		references = append(references, Reference{identifier: entry.identifier, version: entry.version})
	}
	sort.Slice(references, func(i, j int) bool {
		if references[i].identifier != references[j].identifier {
			return references[i].identifier < references[j].identifier
		}
		return references[i].version < references[j].version
	})
	return references
}
