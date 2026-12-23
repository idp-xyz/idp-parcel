package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件是计价评价登记册的伴生列表读端口（票 admin-skeleton-closure-batch/03，读面
// 形状照 ADR-0077 通例逐字成立）：管理台 pricing-evaluation 页的供数面。不拓宽既有
// 写口（EvaluationStore）——扩写侧接口会拆全部写侧测试替身，伴生读端口另立，理由与
// 本包 catalogue_read 两口同句。
//
// 上列的是**检索列面**的照实转写：评价的权威内容在领域折装的快照里（snapshot 列），
// 读回要经领域整图重验含摘要自校——那是 EvaluationStore.FindByID 装载的纪律；目录
// 上列不重建领域对象、不形成判断，列面与登记字段对齐，不发明列，快照不透出。评价
// 对象、方向、金额等语义细节都住在快照内，属详情读法（届时按装载纪律另立），本口
// 不从 jsonb 里抠字段冒充列。
//
// 租户在方法签名上（ADR-0077 Decision 五）；Limit 必须为正，每页多大由接入面按渠道
// 契约裁决，读口只拒绝无意义的取值；空登记册如实交回空列表（Decision 四：空册本身
// 就是内容——评价的写入方是评价编排，编排在接入渠道墙后面，册空是墙拦不是缺陷）。
//
// 翻页、排序与筛选照 ADR-0144（票 catalogue-read-pagination-rollout/04）：查询对象由端点按 EvaluationPages 解出，
// 读口答「本页评价 + 下一游标 + 总数」。

// EvaluationCatalogueRow 是计价评价登记册上列的一行：一次已落册评价的检索列面。
// 状态封闭五格（COMPLETED/PENDING/CONFLICT/FAILED/UNRATABLE，迁移 CHECK 钉住）；
// 语义摘要供冒名比对、方案内容摘要与规范化版本供重放可比性判断（ADR-0014），
// 三样都是登记册汇总好的检索列，照登转写。对象、方向、价卡与金额不在这一行上：要给人看的由端点经 EvaluationContents
// 装载评价取得；库里另有由快照生成的检索列，只供 q 与筛选。
type EvaluationCatalogueRow struct {
	EvaluationID      string
	Status            string
	SemanticDigest    string
	PlanContentDigest string
	Canonicalization  string
	RecordedAt        time.Time
	// LaterCompletion 是没算成的那一笔后来算成的评价：同一对象、同一方向，晚于它且已完成的头一份。空串即没有，或这一行本来
	// 就算成了。一件货给客户只收一笔运费，换了价卡算成也是它的下文；供应商的价一段一张卡，派送失败再派又另收一次，
	// 所以只认同一张价卡、同一个计价时间（收费发生的那一刻，重算不变）的，免得把别段、别次的那一笔说成这一笔的下文。复核时
	// 重算出来的不算。
	LaterCompletion string
}

// EvaluationCatalogueRead 是计价评价登记册的伴生列表读端口。
type EvaluationCatalogueRead interface {
	ListEvaluations(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[EvaluationCatalogueRow], error)
}

// EvaluationContents 按标识成批装载本租户的评价（经快照整图重验）。名单里没有的、别的租户的，都不出现在答复里。
type EvaluationContents interface {
	FindByIDs(ctx context.Context, tenant domain.TenantID, ids []domain.EvaluationID) ([]domain.PricingEvaluation, error)
}
