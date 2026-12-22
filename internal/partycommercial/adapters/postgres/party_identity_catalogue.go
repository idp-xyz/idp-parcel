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

const companyVersionsSQL = `company_version AS (
        SELECT DISTINCT ON (legal_entity_id) legal_entity_id, party_id, effective_from, deactivated_at,
               registration_country, lifetime_registration_numbers, recorded_at, registered_by
          FROM party_commercial.legal_entity_registration WHERE tenant_id = $1
         ORDER BY legal_entity_id, revision DESC)`

// 关系按起点时的公司身份归类。代送授权独立于普通合作，历史外部关系只在关系册保留。
const classifiedRelationshipsSQL = companyVersionsSQL + `, latest_relationship AS (
       SELECT DISTINCT ON (relationship_id) *
         FROM party_commercial.party_relationship_registration
        WHERE tenant_id = $1 ORDER BY relationship_id, revision DESC
     ), classified AS (
       SELECT r.*, CASE WHEN r.role = 'AUTHORIZED_DELIVERING_PARTY' THEN 'DELIVERY'
                 WHEN sides.n=2 THEN 'INTERNAL' WHEN sides.n=1 THEN 'DIRECT' ELSE 'LEGACY' END AS category
         FROM latest_relationship r CROSS JOIN LATERAL (
             SELECT count(DISTINCT c.party_id) AS n FROM company_version c
              WHERE c.party_id IN (r.holder_party_id, r.counterparty_party_id)
                AND c.effective_from <= r.effective_starts_at
                AND (c.deactivated_at IS NULL OR c.deactivated_at > r.effective_starts_at)
         ) sides
     )`

// 身份与资料分开。单位与主体只按租户内的 party_id 关联，即使两本册的编码不同也不猜测对应关系。
// 只有当前生效的资料参加展示和检索。多主体没有唯一生效来源时保留关联，避免混用不同主体的联系人。
var businessPartyListed = `WITH party AS (
        SELECT DISTINCT ON (party_id) *
          FROM party_commercial.business_party_registration
         WHERE tenant_id = $1
         ORDER BY party_id, revision DESC
     ), ` + classifiedRelationshipsSQL + `, relation AS (
          SELECT * FROM classified WHERE category IN ('DIRECT','INTERNAL')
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
        SELECT customer_party_id AS party_id, count(*) AS accounts,
               bool_or(deactivated_at IS NULL OR deactivated_at > now()) AS active
          FROM account GROUP BY customer_party_id
     ), agreements AS (
        SELECT supplier_party_id AS party_id, count(DISTINCT object_id) AS agreements
          FROM party_commercial.supplier_agreement WHERE tenant_id = $1 GROUP BY supplier_party_id
     ), attached AS (
        SELECT party_id,
               array_agg(legal_entity_id ORDER BY legal_entity_id) AS ids,
               array_agg(legal_entity_id ORDER BY legal_entity_id)
                  FILTER (WHERE deactivated_at IS NULL OR deactivated_at > now()) AS active,
               array_agg(legal_entity_id) FILTER (WHERE effective_from <= now()
                  AND (deactivated_at IS NULL OR deactivated_at > now())) AS effective
          FROM company_version GROUP BY party_id
     ), edges AS (
        SELECT side.party_id, side.other_id, side.holder, role,
               CASE WHEN status NOT IN ('EFFECTIVE','CANDIDATE') OR effective_ends_at <= now() THEN 'ENDED'
                    WHEN status = 'CANDIDATE' THEN 'CANDIDATE'
                    WHEN effective_starts_at > now() THEN 'SCHEDULED' ELSE 'EFFECTIVE' END AS stage
          FROM relation CROSS JOIN LATERAL (VALUES
            (holder_party_id,counterparty_party_id,true),(counterparty_party_id,holder_party_id,false)
          ) AS side(party_id,other_id,holder)
     ), role_totals AS (
        SELECT party_id,holder,role,count(*) AS count,count(*) FILTER (WHERE stage='CANDIDATE') AS candidates,
               count(*) FILTER (WHERE stage='SCHEDULED') AS scheduled
          FROM edges WHERE stage <> 'ENDED'
         GROUP BY party_id,holder,role
     ), network AS (
        SELECT party_id,jsonb_agg(jsonb_build_object('holder',holder,'role',role,'count',count,'candidates',candidates,'scheduled',scheduled)
                     ORDER BY holder,role) AS roles
          FROM role_totals GROUP BY party_id
     ), links AS (
        SELECT e.party_id,
               count(*) FILTER (WHERE stage = 'CANDIDATE') AS pending,
               array_agg(DISTINCT stage) AS stages,
               array_agg(DISTINCT role) FILTER (WHERE holder AND stage = 'CANDIDATE') AS pending_roles,
               count(*) FILTER (WHERE stage = 'EFFECTIVE') AS cooperating,
               count(*) FILTER (WHERE stage = 'SCHEDULED') AS scheduled,
               CASE WHEN bool_or(stage = 'EFFECTIVE') THEN 'EFFECTIVE'
                    WHEN bool_or(stage = 'CANDIDATE') THEN 'CANDIDATE'
                    WHEN bool_or(stage = 'SCHEDULED') THEN 'SCHEDULED' ELSE 'ENDED' END AS stage,
               array_agg(DISTINCT other_id) FILTER (WHERE other.active IS NOT NULL AND stage <> 'ENDED') AS company_ids,
               array_agg(DISTINCT partner.party_name ORDER BY partner.party_name)
                  FILTER (WHERE other.active IS NOT NULL AND stage <> 'ENDED') AS names
          FROM edges e
          LEFT JOIN attached other ON other.party_id = e.other_id
          LEFT JOIN party partner ON partner.party_id = e.other_id
         GROUP BY e.party_id
     ), sources AS (
        SELECT p.party_id, a.ids, a.active, owner.legal_entity_id,
               CASE WHEN a.ids IS NULL THEN p.registration_country ELSE owner.registration_country END AS country,
               CASE WHEN a.ids IS NULL THEN p.lifetime_registration_numbers ELSE owner.lifetime_registration_numbers END AS numbers,
               rev.snapshot AS data, rev.recorded_at, rev.registered_by,
               owner.recorded_at AS owner_at, owner.registered_by AS owner_by
          FROM party p
          LEFT JOIN attached a ON a.party_id = p.party_id
          LEFT JOIN company_version owner ON owner.legal_entity_id = CASE
            WHEN cardinality(a.effective) = 1 THEN a.effective[1]
            WHEN cardinality(a.active) = 1 THEN a.active[1]
            WHEN cardinality(a.ids) = 1 THEN a.ids[1] END
          LEFT JOIN LATERAL (
            SELECT snapshot, recorded_at, registered_by FROM (
               SELECT revision,snapshot,recorded_at,registered_by
                 FROM party_commercial.legal_entity_profile_revision
                WHERE tenant_id = $1 AND legal_entity_id = owner.legal_entity_id
                  AND owner.legal_entity_id = ANY(a.effective) AND effective_from <= now()
               UNION ALL
               SELECT revision,snapshot,recorded_at,registered_by
                 FROM party_commercial.business_party_profile_revision
                WHERE tenant_id = $1 AND party_id = p.party_id AND a.ids IS NULL AND effective_from <= now()
            ) AS revisions ORDER BY revision DESC LIMIT 1
          ) rev ON true
     ), profile AS (
        SELECT sources.*, data -> 'contacts' AS contacts, data -> 'serviceCategories' AS services,
               COALESCE(data #>> '{companyFacts,commonName}',data ->> 'commonName','') AS short_name,
               COALESCE(data #>> '{companyFacts,englishName}',(
                 SELECT item ->> 'name' FROM jsonb_array_elements(data -> 'names') item
                  WHERE lower(split_part(item ->> 'language','-',1))='en' LIMIT 1),'') AS english_name,
               array_remove(ARRAY[
                 CASE WHEN data IS NULL OR COALESCE(jsonb_array_length(data -> 'contacts'),0)=0
                            OR COALESCE(data -> 'address',data -> 'registeredAddress') IS NULL
                      THEN 'MISSING' END,
                 CASE WHEN validity.expired THEN 'EXPIRED' END,
                 CASE WHEN validity.soon THEN 'SOON' END
               ], NULL) AS issues
          FROM sources
          CROSS JOIN LATERAL (
            SELECT bool_or(NULLIF(item ->> 'validUntil','') < split_part($2::text,'..',1)) AS expired,
                   bool_or(item ->> 'validUntil' BETWEEN split_part($2::text,'..',1)
                            AND split_part($2::text,'..',2)) AS soon
              FROM jsonb_array_elements(data -> 'taxRegistrationNumbers') item
          ) validity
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
               profile.country AS display_country, profile.ids AS company_ids, profile.active AS active_company_ids,
               profile.legal_entity_id AS company_id, profile.short_name, profile.english_name,
               profile.data -> 'logo' AS logo,
               COALESCE(profile.data #>> '{address,city}', profile.data #>> '{registeredAddress,city}','') AS city,
               ARRAY(SELECT item ->> 'number' FROM jsonb_array_elements(profile.numbers) item) AS display_numbers,
               (SELECT string_agg(item ->> 'number',chr(31)) FROM jsonb_array_elements(profile.numbers) item) AS registration_numbers,
               concat_ws(chr(31),profile.short_name,profile.english_name,array_to_string(profile.ids,chr(31)),
                  (SELECT string_agg(item ->> 'name',chr(31)) FROM jsonb_array_elements(profile.data -> 'names') item)) AS other_names,
               COALESCE(links.stage,'NONE') AS relationship_stage, links.names AS partners, links.company_ids AS partners_ids,
               COALESCE(links.cooperating,0) AS cooperating, COALESCE(links.scheduled,0) AS scheduled,
               links.pending_roles, profile.issues, $2::text AS validity_window,
               COALESCE(links.stages,ARRAY['NONE']) AS stages, COALESCE(links.pending,0) AS pending,
               network.roles AS network_roles,
               (COALESCE(jsonb_array_length(profile.contacts),0)>0)::text AS has_contact,
               greatest(party.recorded_at, profile.recorded_at, profile.owner_at) AS last_changed,
               COALESCE(CASE greatest(party.recorded_at, profile.recorded_at, profile.owner_at)
                 WHEN profile.recorded_at THEN profile.registered_by
                 WHEN profile.owner_at THEN profile.owner_by ELSE party.registered_by END,'') AS last_operator,
               COALESCE(billed.accounts,0) AS customer_accounts, COALESCE(agreements.agreements,0) AS supplier_agreements,
               (SELECT string_agg(concat_ws(' ', entry.value ->> 'system', entry.value ->> 'code'), chr(31))
                  FROM jsonb_array_elements(party.external_references) AS entry(value)) AS external_codes,
               COALESCE((
                   SELECT array_agg(found.word ORDER BY array_position(` + partyCategoryWordsSQL + `, found.word))
                     FROM (
                           SELECT unnest(held.roles) AS word
                           UNION
                           SELECT '` + string(domain.RoleCategory(domain.CustomerRole)) + `' WHERE billed.active
                           UNION
                           SELECT '` + string(domain.OurCompanyCategory) + `' WHERE profile.active IS NOT NULL
                          ) AS found
               ), ARRAY['` + string(domain.NoRoleCategory) + `']) AS categories,
               COALESCE((
                   SELECT array_agg(entry.word ORDER BY array_position(` + partyServiceCategoryWordsSQL + `, entry.word))
                     FROM jsonb_array_elements_text(profile.services) AS entry(word)
               ), ARRAY[]::text[]) AS service_categories,
               (SELECT entry.value
                  FROM jsonb_array_elements(profile.contacts) WITH ORDINALITY AS entry(value, position)
                 ORDER BY CASE WHEN entry.value -> 'primaryFor' ? 'GENERAL' THEN 0
                               WHEN entry.value -> 'primaryFor' ? 'BUSINESS' THEN 1
                               WHEN jsonb_array_length(entry.value -> 'primaryFor') > 0 THEN 2 ELSE 3 END,
                          entry.position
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
          LEFT JOIN agreements ON agreements.party_id = party.party_id
          LEFT JOIN billed ON billed.party_id = party.party_id
          LEFT JOIN network ON network.party_id = party.party_id
          LEFT JOIN links ON links.party_id = party.party_id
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
		Sorts:    map[string]string{"registeredAt": "recorded_at", "effectiveFrom": "effective_from", "partyId": "party_id", "partyName": "party_name"},
		Identity: []string{"party_id"},
		Filters: map[string]string{
			"status": "status", "categories": "categories", "serviceCategories": "service_categories",
			"registrationCountry": "display_country", "companyPartyId": "partners_ids", "relationship": "stages", "exactPartyId": "party_id",
			"maintenance": "issues", "hasContact": "has_contact", "validityWindow": "validity_window",
			"effectiveSince": "effective_from", "effectiveUntil": "effective_from", "registeredSince": "recorded_at", "registeredUntil": "recorded_at",
		},
		// 类别与服务类型是多值维：一行的值里有所给的任一个即匹配（ADR-0378 决定四）。
		MultiValued: []string{"categories", "serviceCategories", "maintenance", "companyPartyId", "relationship"},
		Comparisons: map[string]string{"effectiveSince": ">=", "effectiveUntil": "<=", "registeredSince": ">=", "registeredUntil": "<="},
		Keyword:     []string{"party_id", "party_name", "registration_numbers", "external_codes", "contact_text", "other_names"},
	}),
	listed: businessPartyListed,
	selection: `tenant_id, party_id, party_name,
		        revision, basis_ref, effective_from,
		        deactivated_at, deactivation_basis, recorded_at,
		        registration_country, lifetime_registration_numbers,
		        identity_correction_basis, external_references, status,
		        categories, service_categories, held_live, held_candidate, faced_live, faced_candidate,
		        lead_contact, contact_count, toward_names, toward_parties,
                company_ids, active_company_ids, COALESCE(company_id,''), short_name, english_name, COALESCE(display_country,''),
                display_numbers, city, partners, relationship_stage, cooperating, scheduled, pending_roles, issues,
                customer_accounts, supplier_agreements, last_changed, last_operator, logo, pending, network_roles`,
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
	// 管理台按操作者本地日历传入证照提醒区间。区间也在游标摘要中，跨日不会复用前一天的结果。
	now := time.Now().UTC()
	window := now.Format(time.DateOnly) + ".." + now.AddDate(0, 0, 60).Format(time.DateOnly)
	if values := query.Filters["validityWindow"]; len(values) > 0 {
		from, until, ok := strings.Cut(values[0], "..")
		_, fromErr := time.Parse(time.DateOnly, from)
		_, untilErr := time.Parse(time.DateOnly, until)
		if len(values) != 1 || !ok || fromErr != nil || untilErr != nil || until < from {
			return cataloguepage.Result[ports.BusinessPartyRow]{}, &cataloguepage.MalformedQuery{Reason: "validityWindow 要写成起止日期 YYYY-MM-DD..YYYY-MM-DD"}
		}
		window = values[0]
	}
	return businessPartyRead.page(ctx, catalogue.db, "list business parties", limit, query, tenant.String(), window)
}

func scanBusinessParty(rows pgx.Rows) (ports.BusinessPartyRow, error) {
	var row ports.BusinessPartyRow
	var deactivatedAt *time.Time
	var deactivationBasis *string
	var identification businessPartyIdentificationColumns
	var leadContact []byte
	d := &row.Directory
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
		&d.CompanyIDs, &d.ActiveCompanyIDs, &d.CompanyID, &d.CommonName, &d.EnglishName, &d.Country, &d.Numbers, &d.City,
		&d.Partners, &d.Relationship, &d.Cooperating, &d.Scheduled, &d.PendingRoles, &d.Issues,
		&d.CustomerAccounts, &d.SupplierAgreements, &d.LastChangedAt, &d.LastChangedBy, &d.Logo, &d.Candidates, &d.Roles,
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
	case "partyName":
		value = row.PartyName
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
var partyRelationshipListed = `WITH ` + classifiedRelationshipsSQL + `, party AS (
        SELECT DISTINCT ON (party_id) party_id, party_name
          FROM party_commercial.business_party_registration
         WHERE tenant_id = $1
         ORDER BY party_id, revision DESC
     ), listed AS (
        SELECT relation.category, relation.tenant_id, relation.relationship_id, relation.revision,
               relation.holder_party_id, holder.party_name AS holder_name,
               relation.counterparty_party_id, counterparty.party_name AS counterparty_name,
               relation.role, relation.scope_ref, relation.basis_ref, relation.status,relation.approval_ref,relation.approved_at,
               relation.effective_starts_at, relation.effective_ends_at,
               relation.ended_at, relation.end_basis, relation.successor_party_id,
               relation.recorded_at, COALESCE(relation.registered_by, '') AS registered_by
          FROM classified AS relation
          LEFT JOIN party AS holder ON holder.party_id = relation.holder_party_id
          LEFT JOIN party AS counterparty ON counterparty.party_id = relation.counterparty_party_id
     )`

// partyRelationshipRead：q 覆盖关系号、适用范围与双方的标识、名称，即管理台检索的那几格（角色与状态是筛选维）。
var partyRelationshipRead = catalogueRead[ports.PartyRelationshipRow]{
	binding: ports.PartyRelationshipPages.MustBind(cataloguepage.Columns{
		Sorts: map[string]string{
			"registeredAt": "recorded_at", "effectiveStartsAt": "effective_starts_at", "relationshipId": "relationship_id",
		},
		Identity: []string{"relationship_id"},
		Filters: map[string]string{
			"status": "status", "role": "role",
			"category": "category", "holderId": "holder_party_id", "counterpartyId": "counterparty_party_id",
		},
		Keyword: []string{
			"relationship_id", "holder_party_id", "holder_name", "counterparty_party_id", "counterparty_name", "scope_ref",
		},
	}),
	listed: partyRelationshipListed,
	selection: `category, tenant_id, relationship_id, revision,
		        holder_party_id, holder_name,
		        counterparty_party_id, counterparty_name,
		        role, scope_ref, basis_ref, status,COALESCE(approval_ref,''),approved_at,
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
		&row.Category, &row.TenantID, &row.RelationshipID, &row.Revision,
		&row.HolderID, &holderName,
		&row.CounterpartyID, &counterpartyName,
		&row.Role, &row.Scope, &row.Basis, &row.Status, &row.ApprovalReference, &row.ApprovedAt,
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
