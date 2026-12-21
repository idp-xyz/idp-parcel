package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件把参与方身份目录读端口（ADR-0077）挂在 OperationsCatalogue 上：集团与法人、
// 业务参与方两页的供数面。上列对象是各身份/关系的**最新修订**；修订史是登记册的
// 证据面，不是目录的行。
//
// 翻页、排序与筛选照 ADR-0144（票 catalogue-read-pagination-rollout/11）：先把每个身份折叠到最新修订、导出状态、左连接
// 名称（各册的 listed），再在它上面按筛选与 q 数总数、按「排序维值 + 标识」取游标之后的行——状态与名称都是折叠之后才有
// 的列，条件只能落在那之后。各册的声明在 ports.BusinessPartyPages 等处。
var _ ports.PartyIdentityCatalogueRead = (*OperationsCatalogue)(nil)

// identityNumbersText 把 jsonb 号数组里的号抽成一段文本供 q 覆盖：整列转文本会让检索词命中键名（typeCode、number）与引号，
// 所以只抽值。各号之间用 chr(31) 隔开——检索词里打不出这个字符，带空格的检索词就不会把相邻两个号拼成一次命中。alias 是带
// lifetime_registration_numbers 列的那一行。
func identityNumbersText(alias string) string {
	return `(SELECT string_agg(entry.value ->> 'number', chr(31))
		          FROM jsonb_array_elements(` + alias + `.lifetime_registration_numbers) AS entry(value))`
}

// businessPartyListed 是业务参与方总数与取页共用的前半句。名称就在本册行上，不必连过来。status 的导出与法人册、
// 客户账户册逐字相同（停用判断在先，其次生效时点），因为它们用的是同一个 domain.IdentityLifecycle。外部编码照管理台的
// 检索口径每项抽成「系统 编码」一段，q 写系统名加编码也命中；项与项之间用 chr(31) 隔开（理由同 identityNumbersText）。
//
// 类别与关系段数（ADR-0378 决定二、三）是 domain.PartyCategoriesAt 的 SQL 镜像：把参与方关系、客户账户、责任法人三本册
// 各折叠到最新修订，按所指的参与方标识聚成「有没有那样一行」，再左连接到本册——
//   - held：它作为持有方的在用（候选或已生效）关系，聚出担任的角色与段数；
//   - faced：它作为相对方的在用关系，只聚段数（别人对它担任角色，不给它角色）；
//   - billed：它是某个未停用客户账户的所属客户参与方（客户角色的另一条）；
//   - pinned：它被某个未停用的责任法人钉着（我方公司）。
//
// 服务类型取自参与方资料册此刻生效的那一版（生效时点不晚于 now() 的修订里修订号最大的，判据同
// domain.EffectiveBusinessPartyProfileRevision），读它快照里的 serviceCategories；没有生效的资料、或那一版没登，是空数组。
//
// 联系人取自同一版资料快照里的 contacts：行上摆一位（头一个带 primaryFor 的，没有就是登记次序的头一位）与总位数，
// 另把各位的姓名、电话、邮箱连成一串给 q 检索——接到一个电话，按来电的人或号码找得到是哪家单位。
//
// toward 是它担任角色所面对的各方（在用关系的相对方去重）：家数，加按名称排的头三家的名称。名录那一格要答的是「对谁」，
// 段数答不了；名称在本册查不到的（写入门失败才有的悬空引用）带标识。
//
// 「未停用」与 status 那一格同一句判据取反，时点同为 now()。先聚后连而不是逐行去探：探要对每个参与方扫一遍折叠出来的
// 册，聚一遍之后是按标识的散列连接。类别照词表次序排，一项都没有时是只含无角色的一格，永不为空。
var businessPartyListed = `WITH party AS (
        SELECT DISTINCT ON (party_id) *
          FROM party_commercial.business_party_registration
         WHERE tenant_id = $1
         ORDER BY party_id, revision DESC
     ), relation AS (
        SELECT DISTINCT ON (relationship_id) holder_party_id, counterparty_party_id, role, status
          FROM party_commercial.party_relationship_registration
         WHERE tenant_id = $1
         ORDER BY relationship_id, revision DESC
     ), held AS (
        SELECT holder_party_id AS party_id,
               array_agg(DISTINCT role) AS roles,
               count(*) AS live,
               count(*) FILTER (WHERE status = 'CANDIDATE') AS candidate
          FROM relation
         WHERE status IN ('CANDIDATE', 'EFFECTIVE')
         GROUP BY holder_party_id
     ), faced AS (
        SELECT counterparty_party_id AS party_id,
               count(*) AS live,
               count(*) FILTER (WHERE status = 'CANDIDATE') AS candidate
          FROM relation
         WHERE status IN ('CANDIDATE', 'EFFECTIVE')
         GROUP BY counterparty_party_id
     ), toward AS (
        SELECT facing.party_id,
               count(*) AS parties,
               (array_agg(facing.party_name ORDER BY facing.party_name, facing.other_party_id))[1:3] AS names
          FROM (
                SELECT DISTINCT relation.holder_party_id AS party_id,
                       relation.counterparty_party_id AS other_party_id,
                       COALESCE(other.party_name, relation.counterparty_party_id) AS party_name
                  FROM relation
                  LEFT JOIN party AS other ON other.party_id = relation.counterparty_party_id
                 WHERE relation.status IN ('CANDIDATE', 'EFFECTIVE')
               ) AS facing
         GROUP BY facing.party_id
     ), account AS (
        SELECT DISTINCT ON (account_id) customer_party_id, deactivated_at
          FROM party_commercial.customer_account_registration
         WHERE tenant_id = $1
         ORDER BY account_id, revision DESC
     ), billed AS (
        SELECT DISTINCT customer_party_id AS party_id
          FROM account
         WHERE NOT (deactivated_at IS NOT NULL AND deactivated_at <= now())
     ), entity AS (
        SELECT DISTINCT ON (legal_entity_id) party_id, deactivated_at
          FROM party_commercial.legal_entity_registration
         WHERE tenant_id = $1
         ORDER BY legal_entity_id, revision DESC
     ), pinned AS (
        SELECT DISTINCT party_id
          FROM entity
         WHERE NOT (deactivated_at IS NOT NULL AND deactivated_at <= now())
     ), profile AS (
        SELECT DISTINCT ON (party_id) party_id, snapshot -> 'serviceCategories' AS services,
               snapshot -> 'contacts' AS contacts
          FROM party_commercial.business_party_profile_revision
         WHERE tenant_id = $1 AND effective_from <= now()
         ORDER BY party_id, revision DESC
     ), listed AS (
        SELECT party.tenant_id, party.party_id, party.party_name,
               party.revision, party.basis_ref, party.effective_from,
               party.deactivated_at, party.deactivation_basis, party.recorded_at,
               party.registration_country, party.lifetime_registration_numbers,
               party.identity_correction_basis, party.external_references,
               CASE
                   WHEN party.deactivated_at IS NOT NULL AND party.deactivated_at <= now()
                       THEN 'DEACTIVATED'
                   WHEN party.effective_from <= now() THEN 'EFFECTIVE'
                   ELSE 'REGISTERED'
               END AS status,
               ` + identityNumbersText("party") + ` AS registration_numbers,
               (SELECT string_agg(concat_ws(' ', entry.value ->> 'system', entry.value ->> 'code'), chr(31))
                  FROM jsonb_array_elements(party.external_references) AS entry(value)) AS external_codes,
               COALESCE((
                   SELECT array_agg(found.word ORDER BY array_position(` + partyCategoryWordsSQL + `, found.word))
                     FROM (
                           SELECT unnest(held.roles) AS word
                           UNION
                           SELECT '` + string(domain.RoleCategory(domain.CustomerRole)) + `' WHERE billed.party_id IS NOT NULL
                           UNION
                           SELECT '` + string(domain.OurCompanyCategory) + `' WHERE pinned.party_id IS NOT NULL
                          ) AS found
               ), ARRAY['` + string(domain.NoRoleCategory) + `']) AS categories,
               COALESCE((
                   SELECT array_agg(entry.word ORDER BY array_position(` + partyServiceCategoryWordsSQL + `, entry.word))
                     FROM jsonb_array_elements_text(profile.services) AS entry(word)
               ), ARRAY[]::text[]) AS service_categories,
               (SELECT entry.value
                  FROM jsonb_array_elements(profile.contacts) WITH ORDINALITY AS entry(value, position)
                 ORDER BY (jsonb_array_length(COALESCE(entry.value -> 'primaryFor', '[]'::jsonb)) > 0) DESC, entry.position
                 LIMIT 1) AS lead_contact,
               COALESCE(jsonb_array_length(profile.contacts), 0) AS contact_count,
               (SELECT string_agg(
                           concat_ws(' ', entry.value ->> 'name', entry.value ->> 'phone', entry.value ->> 'email'), chr(31))
                  FROM jsonb_array_elements(profile.contacts) AS entry(value)) AS contact_text,
               COALESCE(toward.names, ARRAY[]::text[]) AS toward_names, COALESCE(toward.parties, 0) AS toward_parties,
               COALESCE(held.live, 0) AS held_live, COALESCE(held.candidate, 0) AS held_candidate,
               COALESCE(faced.live, 0) AS faced_live, COALESCE(faced.candidate, 0) AS faced_candidate
          FROM party
          LEFT JOIN held ON held.party_id = party.party_id
          LEFT JOIN faced ON faced.party_id = party.party_id
          LEFT JOIN toward ON toward.party_id = party.party_id
          LEFT JOIN billed ON billed.party_id = party.party_id
          LEFT JOIN pinned ON pinned.party_id = party.party_id
          LEFT JOIN profile ON profile.party_id = party.party_id
     )`

// partyCategoryWordsSQL 是类别词表写成的 SQL 文本数组字面量，只给上面那一句按词表次序排类别用。词取自领域的
// domain.PartyCategoryWords——全大写加下划线的常量，不含引号，直接拼进语句。
var partyCategoryWordsSQL = "ARRAY['" + strings.Join(domain.PartyCategoryWords(), "','") + "']"

// partyServiceCategoryWordsSQL 是服务类型词表写成的 SQL 文本数组字面量，用法与拼法同 partyCategoryWordsSQL。
var partyServiceCategoryWordsSQL = "ARRAY['" + strings.Join(domain.PartyServiceCategoryWords(), "','") + "']"

// businessPartyRead：q 覆盖参与方号、名称、行上的识别信息（终身注册号、外部编码）与生效资料上各位联系人的姓名、电话、
// 邮箱，即管理台检索的那几格。
var businessPartyRead = catalogueRead[ports.BusinessPartyRow]{
	binding: ports.BusinessPartyPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"registeredAt": "recorded_at", "effectiveFrom": "effective_from", "partyId": "party_id"},
		Identity: []string{"party_id"},
		Filters: map[string]string{
			"status": "status", "categories": "categories", "serviceCategories": "service_categories",
		},
		// 类别与服务类型是多值维：一行的值里有所给的任一个即匹配（ADR-0378 决定四）。
		MultiValued: []string{"categories", "serviceCategories"},
		Keyword:     []string{"party_id", "party_name", "registration_numbers", "external_codes", "contact_text"},
	}),
	listed: businessPartyListed,
	selection: `tenant_id, party_id, party_name,
		        revision, basis_ref, effective_from,
		        deactivated_at, deactivation_basis, recorded_at,
		        registration_country, lifetime_registration_numbers,
		        identity_correction_basis, external_references, status,
		        categories, service_categories, held_live, held_candidate, faced_live, faced_candidate,
		        lead_contact, contact_count, toward_names, toward_parties`,
	scan:     scanBusinessParty,
	position: businessPartyPosition,
}

// ListBusinessParties 上列业务参与方身份本体的最新修订。
func (catalogue *OperationsCatalogue) ListBusinessParties(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.BusinessPartyRow], error) {
	return businessPartyRead.page(ctx, catalogue.db, "list business parties", limit, query, tenant.String())
}

func scanBusinessParty(rows pgx.Rows) (ports.BusinessPartyRow, error) {
	var row ports.BusinessPartyRow
	var deactivatedAt *time.Time
	var deactivationBasis *string
	var identification businessPartyIdentificationColumns
	var leadContact []byte
	if err := rows.Scan(
		&row.TenantID, &row.PartyID, &row.PartyName,
		&row.Revision, &row.Basis, &row.EffectiveFrom,
		&deactivatedAt, &deactivationBasis, &row.RegisteredAt,
		&identification.country, &identification.numbers,
		&identification.correction, &identification.references,
		&row.Status,
		&row.Categories, &row.ServiceCategories,
		&row.RelationshipCounts.AsHolder.Live, &row.RelationshipCounts.AsHolder.Candidate,
		&row.RelationshipCounts.AsCounterparty.Live, &row.RelationshipCounts.AsCounterparty.Candidate,
		&leadContact, &row.ContactCount, &row.HeldToward.Names, &row.HeldToward.Parties,
	); err != nil {
		return row, err
	}
	if leadContact != nil {
		// 快照里联系人的写法同 legalEntityProfileContactDoc；名录只要这三格。
		var contact struct {
			Name  string `json:"name"`
			Phone string `json:"phone"`
			Email string `json:"email"`
		}
		if err := json.Unmarshal(leadContact, &contact); err != nil {
			return row, fmt.Errorf("decode lead contact of %s: %w", row.PartyID, err)
		}
		row.LeadContact = ports.PartyLeadContact{Name: contact.Name, Phone: contact.Phone, Email: contact.Email}
		row.HasLeadContact = true
	}
	if err := identification.apply(&row.BusinessPartyIdentificationRow); err != nil {
		return row, err
	}
	if deactivatedAt != nil {
		row.DeactivatedAt = *deactivatedAt
		row.HasDeactivation = true
		if deactivationBasis != nil {
			row.DeactivationBasis = *deactivationBasis
		}
	}
	return row, nil
}

func businessPartyPosition(row ports.BusinessPartyRow, sortField string) cataloguepage.Position {
	value := row.PartyID
	switch sortField {
	case "registeredAt":
		value = cataloguepage.FormatInstant(row.RegisteredAt)
	case "effectiveFrom":
		value = cataloguepage.FormatInstant(row.EffectiveFrom)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.PartyID}}
}

// groupLegalEntityListed 是法人总数与取页共用的前半句：法人折叠到最新修订，左连接参与方册的最新修订取名称。
//
// status 在 SQL 里按 now() 导出，是 domain.IdentityLifecycle.StatusAt 的逐字镜像：
// 停用判断在先（生效前撤下的登记自撤下时点起即已停用），其次生效时点。目录答的是
// 「装载时点的状态」，行上同时携带全部生命周期事实，消费方要别的时点自己判。
var groupLegalEntityListed = `WITH entity AS (
        SELECT DISTINCT ON (legal_entity_id) *
          FROM party_commercial.legal_entity_registration
         WHERE tenant_id = $1
         ORDER BY legal_entity_id, revision DESC
     ), party AS (
        SELECT DISTINCT ON (party_id) party_id, party_name
          FROM party_commercial.business_party_registration
         WHERE tenant_id = $1
         ORDER BY party_id, revision DESC
     ), listed AS (
        SELECT entity.tenant_id, entity.legal_entity_id, entity.party_id,
               party.party_name,
               entity.revision, entity.basis_ref, entity.effective_from,
               entity.deactivated_at, entity.deactivation_basis, entity.recorded_at,
               entity.registration_country, entity.lifetime_registration_numbers,
               entity.identity_correction_basis,
               CASE
                   WHEN entity.deactivated_at IS NOT NULL AND entity.deactivated_at <= now()
                       THEN 'DEACTIVATED'
                   WHEN entity.effective_from <= now() THEN 'EFFECTIVE'
                   ELSE 'REGISTERED'
               END AS status,
               ` + identityNumbersText("entity") + ` AS registration_numbers,
               CASE WHEN entity.effective_from <= now() AND (entity.deactivated_at IS NULL OR entity.deactivated_at > now())
                    THEN (SELECT concat_ws(' ', profile.snapshot #>> '{companyFacts,commonName}',
                                                profile.snapshot #>> '{companyFacts,englishName}')
                            FROM party_commercial.legal_entity_profile_revision AS profile
                           WHERE profile.tenant_id = entity.tenant_id AND profile.legal_entity_id = entity.legal_entity_id
                             AND profile.effective_from <= now()
                           ORDER BY profile.revision DESC LIMIT 1)
               END AS profile_names
          FROM entity
          LEFT JOIN party ON party.party_id = entity.party_id
     )`

// groupLegalEntityRead：q 覆盖法人号、所钉参与方的标识与名称、注册国家与终身注册号。资料名称按当前时点取已生效的最高修订。
var groupLegalEntityRead = catalogueRead[ports.GroupLegalEntityRow]{
	binding: ports.GroupLegalEntityPages.MustBind(cataloguepage.Columns{
		Sorts: map[string]string{
			"registeredAt": "recorded_at", "effectiveFrom": "effective_from", "legalEntityId": "legal_entity_id",
		},
		Identity: []string{"legal_entity_id"},
		Filters:  map[string]string{"status": "status", "registrationCountry": "registration_country"},
		Keyword: []string{
			"legal_entity_id", "party_id", "party_name", "registration_country", "registration_numbers", "profile_names",
		},
	}),
	listed: groupLegalEntityListed,
	selection: `tenant_id, legal_entity_id, party_id,
		        party_name,
		        revision, basis_ref, effective_from,
		        deactivated_at, deactivation_basis, recorded_at,
		        registration_country, lifetime_registration_numbers,
		        identity_correction_basis, status`,
	scan:     scanGroupLegalEntity,
	position: groupLegalEntityPosition,
}

// ListGroupLegalEntities 上列责任法人的最新修订，名称从参与方册转写。
func (catalogue *OperationsCatalogue) ListGroupLegalEntities(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.GroupLegalEntityRow], error) {
	return groupLegalEntityRead.page(ctx, catalogue.db, "list group legal entities", limit, query, tenant.String())
}

func scanGroupLegalEntity(rows pgx.Rows) (ports.GroupLegalEntityRow, error) {
	var row ports.GroupLegalEntityRow
	var partyName *string
	var deactivatedAt *time.Time
	var deactivationBasis *string
	var identity identityLayerColumns
	if err := rows.Scan(
		&row.TenantID, &row.LegalEntityID, &row.PartyID,
		&partyName,
		&row.Revision, &row.Basis, &row.EffectiveFrom,
		&deactivatedAt, &deactivationBasis, &row.RegisteredAt,
		&identity.country, &identity.numbers, &identity.correction,
		&row.Status,
	); err != nil {
		return row, err
	}
	if err := identity.apply(
		&row.HasIdentityLayer, &row.RegistrationCountry, &row.LifetimeNumbers,
		&row.HasIdentityCorrection, &row.IdentityCorrectionBasis,
	); err != nil {
		return row, err
	}
	if partyName != nil {
		row.PartyName = *partyName
		row.HasPartyName = true
	}
	if deactivatedAt != nil {
		row.DeactivatedAt = *deactivatedAt
		row.HasDeactivation = true
		if deactivationBasis != nil {
			row.DeactivationBasis = *deactivationBasis
		}
	}
	return row, nil
}

func groupLegalEntityPosition(row ports.GroupLegalEntityRow, sortField string) cataloguepage.Position {
	value := row.LegalEntityID
	switch sortField {
	case "registeredAt":
		value = cataloguepage.FormatInstant(row.RegisteredAt)
	case "effectiveFrom":
		value = cataloguepage.FormatInstant(row.EffectiveFrom)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.LegalEntityID}}
}

// partyRelationshipListed 是关系总数与取页共用的前半句：关系折叠到最新修订，双方名称从参与方册左连接转写。
//
// status 照存的关系状态事实转写（CANDIDATE/EFFECTIVE/EXPIRED/REVOKED/SUPERSEDED），
// 不随装载时钟走：关系是否仍在有效区间内由消费方对区间判断，目录不代答——与身份
// 三册的时点导出状态刻意不同，两种状态的来源不同（关系状态经登记的真转换到达，
// 身份状态是生效/停用时点的推导）。
var partyRelationshipListed = `WITH relation AS (
        SELECT DISTINCT ON (relationship_id) *
          FROM party_commercial.party_relationship_registration
         WHERE tenant_id = $1
         ORDER BY relationship_id, revision DESC
     ), party AS (
        SELECT DISTINCT ON (party_id) party_id, party_name
          FROM party_commercial.business_party_registration
         WHERE tenant_id = $1
         ORDER BY party_id, revision DESC
     ), listed AS (
        SELECT relation.tenant_id, relation.relationship_id, relation.revision,
               relation.holder_party_id, holder.party_name AS holder_name,
               relation.counterparty_party_id, counterparty.party_name AS counterparty_name,
               relation.role, relation.scope_ref, relation.basis_ref, relation.status,
               relation.effective_starts_at, relation.effective_ends_at,
               relation.ended_at, relation.end_basis, relation.successor_party_id,
               relation.recorded_at, COALESCE(relation.registered_by, '') AS registered_by
          FROM relation
          LEFT JOIN party AS holder ON holder.party_id = relation.holder_party_id
          LEFT JOIN party AS counterparty ON counterparty.party_id = relation.counterparty_party_id
     )`

// partyRelationshipRead：q 覆盖关系号与双方的标识、名称，即管理台检索的那几格（角色与状态是筛选维）。
var partyRelationshipRead = catalogueRead[ports.PartyRelationshipRow]{
	binding: ports.PartyRelationshipPages.MustBind(cataloguepage.Columns{
		Sorts: map[string]string{
			"registeredAt": "recorded_at", "effectiveStartsAt": "effective_starts_at", "relationshipId": "relationship_id",
		},
		Identity: []string{"relationship_id"},
		Filters: map[string]string{
			"status": "status", "role": "role",
			"holderId": "holder_party_id", "counterpartyId": "counterparty_party_id",
		},
		Keyword: []string{
			"relationship_id", "holder_party_id", "holder_name", "counterparty_party_id", "counterparty_name",
		},
	}),
	listed: partyRelationshipListed,
	selection: `tenant_id, relationship_id, revision,
		        holder_party_id, holder_name,
		        counterparty_party_id, counterparty_name,
		        role, scope_ref, basis_ref, status,
		        effective_starts_at, effective_ends_at,
		        ended_at, end_basis, successor_party_id,
		        recorded_at, registered_by`,
	scan:     scanPartyRelationship,
	position: partyRelationshipPosition,
}

// ListPartyRelationships 上列参与方关系的最新修订。
func (catalogue *OperationsCatalogue) ListPartyRelationships(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.PartyRelationshipRow], error) {
	return partyRelationshipRead.page(ctx, catalogue.db, "list party relationships", limit, query, tenant.String())
}

func scanPartyRelationship(rows pgx.Rows) (ports.PartyRelationshipRow, error) {
	var row ports.PartyRelationshipRow
	var holderName, counterpartyName *string
	var endsAt, endedAt *time.Time
	var endBasis, successor *string
	if err := rows.Scan(
		&row.TenantID, &row.RelationshipID, &row.Revision,
		&row.HolderID, &holderName,
		&row.CounterpartyID, &counterpartyName,
		&row.Role, &row.Scope, &row.Basis, &row.Status,
		&row.EffectiveStartsAt, &endsAt,
		&endedAt, &endBasis, &successor,
		&row.RegisteredAt, &row.RegisteredBy,
	); err != nil {
		return row, err
	}
	if holderName != nil {
		row.HolderName = *holderName
		row.HasHolderName = true
	}
	if counterpartyName != nil {
		row.CounterpartyName = *counterpartyName
		row.HasCounterpartyName = true
	}
	if endsAt != nil {
		row.EffectiveEndsAt = *endsAt
		row.HasEffectiveEnd = true
	}
	if endedAt != nil {
		row.EndedAt = *endedAt
		row.HasEnd = true
	}
	if endBasis != nil {
		row.EndBasis = *endBasis
	}
	if successor != nil {
		row.SuccessorID = *successor
	}
	return row, nil
}

func partyRelationshipPosition(row ports.PartyRelationshipRow, sortField string) cataloguepage.Position {
	value := row.RelationshipID
	switch sortField {
	case "registeredAt":
		value = cataloguepage.FormatInstant(row.RegisteredAt)
	case "effectiveStartsAt":
		value = cataloguepage.FormatInstant(row.EffectiveStartsAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.RelationshipID}}
}
