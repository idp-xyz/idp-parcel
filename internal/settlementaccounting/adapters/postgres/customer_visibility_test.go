package postgres_test

import (
	"slices"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// seedCustomerBooks 播一家客户在账上的一整套，标识都以 key 结尾：结算政策 → 合同 → 客户账户，应收账户，一笔估出来、只有计费请求记着
// 账户的费用，对账单与未了结的争议，映射到单上的资金，赔付，包裹的经营结果，受理前估价。
func (fixture *catalogueFixture) seedCustomerBooks(t *testing.T, key, contractAccount string) {
	t.Helper()
	for _, version := range []struct {
		kind int
		id   string
	}{{2, "SYN-CONTRACT-" + key}, {7, "SYN-POLICY-" + key}} {
		fixture.seed(t, `INSERT INTO party_commercial.commercial_version
			(tenant_id, object_kind, object_id, version_label, scope_ref, content_digest, effective_starts_at, status, snapshot, published_at)
			VALUES ($1, $2, $3, 'v1', 'SYN-SCOPE', 'digest', $4, 3, '{}', $4)`, catalogueTenant, version.kind, version.id, catalogueBaseAt)
	}
	fixture.seed(t, `INSERT INTO party_commercial.customer_contract_content (tenant_id, object_kind, object_id, version_label, customer_account_id)
		VALUES ($1, 2, $2, 'v1', NULLIF($3, ''))`, catalogueTenant, "SYN-CONTRACT-"+key, contractAccount)
	fixture.seed(t, `INSERT INTO party_commercial.commercial_settlement_policy
		(tenant_id, object_kind, object_id, version_label, method, legal_entity_ref, counterparty_ref, contract_label, charge_scope_ref, currency_code, effective_starts_at)
		VALUES ($1, 7, $2, 'v1', 'TERMS', 'SYN-LE-01', $3, $4, 'SYN-SCOPE', 'CNY', $5)`,
		catalogueTenant, "SYN-POLICY-"+key, "SYN-CP-"+key, "SYN-CONTRACT-"+key+"/v1", catalogueBaseAt)
	fixture.seed(t, `INSERT INTO settlement_accounting.settlement_account
		(tenant_id, account_id, legal_entity_id, counterparty_id, direction, currency, settlement_policy_id, responsibility_basis, registered_at)
		VALUES ($1, $2, 'SYN-LE-01', $3, 'RECEIVABLE', 'CNY', $4, 'SYN-BASIS', $5)`,
		catalogueTenant, "SYN-SA-"+key, "SYN-CP-"+key, "SYN-POLICY-"+key, catalogueBaseAt)

	fixture.seedCustomerCharge(t, catalogueTenant, "SYN-CHG-"+key, "SYN-FEE-01", "ESTIMATED", "CNY", 1000, "CNY", 1000, "", "")
	fixture.seed(t, `INSERT INTO settlement_accounting.warehouse_charge_request (tenant_id, occurrence_id, version, status, charge_id, account_id)
		VALUES ($1, $2, 1, 'FORMED', $3, $4)`, catalogueTenant, "SYN-OCC-"+key, "SYN-CHG-"+key, "SYN-SA-"+key)
	fixture.seed(t, `INSERT INTO settlement_accounting.charge_adjustment
		(tenant_id, adjustment_id, charge_id, kind, direction, authorization_ref, original_currency, original_minor, settlement_currency, settlement_minor, formed_at, recorded_at)
		VALUES ($1, $2, $3, 'COMMERCIAL_CONCESSION', 'CREDIT', 'SYN-AUTH', 'CNY', 100, 'CNY', 100, $4, $4)`,
		catalogueTenant, "SYN-ADJ-"+key, "SYN-CHG-"+key, catalogueBaseAt)
	fixture.seedStatement(t, catalogueTenant, "SYN-STMT-"+key, false)
	fixture.seed(t, `UPDATE settlement_accounting.customer_statement SET account_id = $3 WHERE tenant_id = $1 AND statement_number = $2`,
		catalogueTenant, "SYN-STMT-"+key, "SYN-SA-"+key)
	fixture.seedDispute(t, catalogueTenant, "SYN-STMT-"+key, "SYN-DSP-"+key, "")
	fixture.seedMappedFact(t, "SYN-FACT-"+key, "STATEMENT", "SYN-STMT-"+key)
	fixture.seed(t, `INSERT INTO settlement_accounting.settlement_application
		(tenant_id, application_id, fact_id, currency, fact_minor, applied_minor, allocations, basis, applied_at, content_digest, recorded_at)
		VALUES ($1, $2, $3, 'CNY', 1000, 1000, '[{}]'::jsonb, 'SYN-BASIS', $4, 'digest', $4)`,
		catalogueTenant, "SYN-APP-"+key, "SYN-FACT-"+key, catalogueBaseAt)
	fixture.seed(t, `INSERT INTO settlement_accounting.operating_result
		(tenant_id, scope_ref, period_ref, basis, currency, components, margin_minor, version, as_of, content_digest, recorded_at)
		VALUES ($1, $2, '2026-12', 'ESTIMATED', 'CNY',
		        '[{"source":"SYN","role":"CUSTOMER_OPERATING_RECEIVABLE","effect":"INCREASES","amountMinor":1000}]'::jsonb, 1000, 'V1', $3, 'digest', $3)`,
		catalogueTenant, "SYN-PARCEL-"+key, catalogueBaseAt)
	fixture.seed(t, `INSERT INTO settlement_accounting.direct_operating_disposition (tenant_id, scope_ref, basis, disposition, reason, recorded_at)
		VALUES ($1, $2, 'CONFIRMED', 'PENDING_JUDGMENT', 'SYN-REASON', $3)`, catalogueTenant, "SYN-PARCEL-"+key, catalogueBaseAt)
	fixture.seedAllocation(t, "SYN-ALLOC-"+key, `[{"target":"SYN-PARCEL-`+key+`","amountMinor":1000}]`)
	fixture.seed(t, `INSERT INTO settlement_accounting.sell_evaluation_initiation_stall
		(tenant_id, parcel_id, billing_moment, source_fact_ref, pricing_basis_at, stop_cause, stopped_at, settlement_account_id)
		VALUES ($1, $2, 'NETWORK_INTAKE_ADOPTED', 'SYN-SRC', $3, 'SELL_BILLING_MOMENT_NOT_ADOPTED', $3, 'SYN-SA')`,
		catalogueTenant, "SYN-PARCEL-"+key, catalogueBaseAt)
	if contractAccount == "" {
		return
	}
	fixture.seed(t, `INSERT INTO parcel_shipment.shipment_request
		(tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
		 current_submission_version_id, declared_parcel_ids, task_waiting_on)
		VALUES ($1, $2, 'SYN', $3, $3, 1, 2, '{}', $4, 'v1', ARRAY[$5], 0)`,
		catalogueTenant, contractAccount, "SYN-REQ-"+key, catalogueBaseAt, "SYN-PARCEL-"+key)
	fixture.seed(t, `INSERT INTO settlement_accounting.pre_acceptance_estimate_trace
		(tenant_id, legal_entity, account_id, currency, control_request_id, shipment_request_ref, submission_version_ref, trial_at, form,
		 pricing_scope_id, price_card, total_minor, trials, recorded_at, detail_recorded)
		VALUES ($1, 'SYN-LE-01', $2, 'CNY', $3, $4, 'v1', $5, 'PER_PARCEL_SELL_TRIAL_SUM', 'SYN-SCOPE', 'PRICE_CARD:SYN-CARD@v1', 1000, '[{}]'::jsonb, $5, false)`,
		catalogueTenant, "SYN-SA-"+key, "SYN-CTRL-"+key, "SYN-REQ-"+key, catalogueBaseAt)
	fixture.seed(t, `INSERT INTO visibility_exception.claim_item
		(tenant_id, batch_ref, item_id, customer_ref, contract_ref, target_ref, kind_ref, submitted_at)
		VALUES ($1, 'SYN-BATCH', $2, $3, 'SYN-CONTRACT', $4, 'LOSS', $5)`,
		catalogueTenant, "SYN-CLAIM-"+key, contractAccount, "SYN-PARCEL-"+key, catalogueBaseAt)
	fixture.seed(t, `INSERT INTO settlement_accounting.claim_compensation
		(tenant_id, compensation_id, claim_batch, claim_item, claim_reference, customer_id, sequence, parcel_id, conclusion_version,
		 legal_entity_id, account_id, currency, goods_minor, freight_minor, entry_minor, method, computation, decided_by, decided_at, recorded_at)
		VALUES ($1, $2, 'SYN-BATCH', $3, $3, $4, 1, $5, 1, 'SYN-LE-01', $6, 'CNY', 500, 0, 500, 'PAYOUT',
		        '{}'::jsonb, 'SYN-OPERATOR', $7, $7)`,
		catalogueTenant, "SYN-COMP-"+key, "SYN-CLAIM-"+key, contractAccount, "SYN-PARCEL-"+key, "SYN-SA-"+key, catalogueBaseAt)
}

func (fixture *catalogueFixture) seedAllocation(t *testing.T, allocation, portions string) {
	t.Helper()
	fixture.seed(t, `INSERT INTO settlement_accounting.cost_allocation
		(tenant_id, allocation_id, source_ref, source_minor, currency, rule_ref, portions, unallocated_minor, version, allocated_at, content_digest, recorded_at)
		VALUES ($1, $2, $2, 1000, 'CNY', 'SYN-RULE', $3::jsonb, 0, 'V1', $4, 'digest', $4)`, catalogueTenant, allocation, portions, catalogueBaseAt)
}

// seedMappedFact 播一笔资金；kind 空串即一条映射都没有。
func (fixture *catalogueFixture) seedMappedFact(t *testing.T, fact, kind, target string) {
	t.Helper()
	seedExternalFundsFactVersion(t, fixture, fact, "RECEIPT_CONFIRMED", 1000, "V1", "", catalogueBaseAt)
	if kind != "" {
		fixture.seedFundsMapping(t, fact, "SYN-MAP-"+fact, kind, target)
	}
}

func (fixture *catalogueFixture) seedFundsMapping(t *testing.T, fact, mapping, kind, target string) {
	t.Helper()
	fixture.seed(t, `INSERT INTO settlement_accounting.funds_mapping
		(tenant_id, mapping_id, fact_id, target_kind, target_ref, basis, mapped_at, content_digest, recorded_at)
		VALUES ($1, $2, $3, $4, $5, 'SYN-BASIS', $6, 'digest', $6)`, catalogueTenant, mapping, fact, kind, target, catalogueBaseAt)
}

// Covers: 账务客户一侧各册按查阅方的客户可见范围收窄——结算账户经它的结算政策与合同认到客户账户，只列看得见的，总数与分面同裁；
// 合同没写客户账户的、还没映射的资金只有看得见全部客户的人读得到；什么都没授的什么都读不到。
func TestTheBooksAreCutToTheCustomersTheReaderSees(t *testing.T) {
	fixture := newCatalogueFixture(t)
	fixture.seedCustomerBooks(t, "A", "SYN-ACCOUNT-A")
	fixture.seedCustomerBooks(t, "B", "SYN-ACCOUNT-B")
	fixture.seedCustomerBooks(t, "N", "")
	fixture.seedMappedFact(t, "SYN-FACT-LOOSE", "", "")
	fixture.seedMappedFact(t, "SYN-FACT-PAY", "PAYABLE", "SYN-PAYABLE-01")
	fixture.seedMappedFact(t, "SYN-FACT-COD", "COLLECTED_PRINCIPAL", "SYN-FACT-COD")
	// 一笔款付了两家：只看得见一家的看不见它。
	fixture.seedMappedFact(t, "SYN-FACT-BOTH", "STATEMENT", "SYN-STMT-A")
	fixture.seedFundsMapping(t, "SYN-FACT-BOTH", "SYN-MAP-BOTH-2", "STATEMENT", "SYN-STMT-B")

	fixture.seedAllocation(t, "SYN-ALLOC-BOTH", `[{"target":"SYN-PARCEL-A","amountMinor":400},{"target":"SYN-PARCEL-B","amountMinor":600}]`)

	db, err := bentopg.NewDB(fixture.pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	compensations, err := adapter.NewClaimCompensations(db)
	if err != nil {
		t.Fatal(err)
	}
	estimates, err := adapter.NewPreAcceptanceEstimateTraces(db)
	if err != nil {
		t.Fatal(err)
	}
	parameters, err := adapter.NewSettlementParameters(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := catalogueTenantID(t, catalogueTenant)
	ctx := t.Context()

	for _, reader := range []struct {
		name    string
		visible domain.CustomerVisibility
		keys    []string
		facts   []string
		// allocations 里的 BOTH 同摊了 A 与 B 的包裹。
		allocations []string
	}{
		{"看得见 A", domain.NewCustomerVisibility(false, []string{"SYN-ACCOUNT-A"}), []string{"A"}, []string{"SYN-FACT-A", "SYN-FACT-PAY"}, []string{"A"}},
		{"看得见 A 与 B", domain.NewCustomerVisibility(false, []string{"SYN-ACCOUNT-A", "SYN-ACCOUNT-B"}), []string{"A", "B"},
			[]string{"SYN-FACT-A", "SYN-FACT-B", "SYN-FACT-BOTH", "SYN-FACT-PAY"}, []string{"A", "B", "BOTH"}},
		{"什么都没授", domain.CustomerVisibility{}, nil, []string{"SYN-FACT-PAY"}, nil},
		{"全部", everyCustomer, []string{"A", "B", "N"},
			[]string{"SYN-FACT-A", "SYN-FACT-B", "SYN-FACT-BOTH", "SYN-FACT-COD", "SYN-FACT-LOOSE", "SYN-FACT-N", "SYN-FACT-PAY"}, []string{"A", "B", "BOTH", "N"}},
	} {
		t.Run(reader.name, func(t *testing.T) {
			expect := func(what, prefix string, got []string, total int64, keys []string, err error) {
				t.Helper()
				if err != nil {
					t.Fatalf("%s：%v", what, err)
				}
				var want []string
				for _, key := range keys {
					want = append(want, prefix+key)
				}
				slices.Sort(got)
				if !slices.Equal(got, want) || total != int64(len(want)) {
					t.Errorf("%s = %v（总数 %d），要 %v", what, got, total, want)
				}
			}
			charges, err := fixture.charges.ListCustomerCharges(ctx, tenant, reader.visible, 10, firstPage(t, ports.CustomerChargePages))
			expect("客户费用", "SYN-CHG-", refsOf(charges.Rows, func(row ports.CustomerChargeCatalogueRow) string { return row.Charge }), charges.Total, reader.keys, err)
			statements, err := fixture.statement.ListCustomerStatements(ctx, tenant, reader.visible, 10, firstPage(t, ports.CustomerStatementPages))
			expect("对账单", "SYN-STMT-", refsOf(statements.Rows, func(row ports.CustomerStatementCatalogueRow) string { return row.StatementNumber }), statements.Total, reader.keys, err)
			disputed, err := fixture.statement.ListDisputedCustomerStatements(ctx, tenant, reader.visible, 10, firstPage(t, ports.DisputedCustomerStatementPages))
			expect("有争议的单", "SYN-STMT-", refsOf(disputed.Statements, func(row ports.CustomerStatementCatalogueRow) string { return row.StatementNumber }), int64(disputed.Count), reader.keys, err)
			facts, err := fixture.funds.ListExternalFundsFacts(ctx, tenant, reader.visible, 10, firstPage(t, ports.ExternalFundsFactPages))
			expect("资金事实", "", refsOf(facts.Rows, func(row ports.ExternalFundsFactCatalogueRow) string { return row.Fact }), facts.Total, reader.facts, err)
			results, err := fixture.operating.ListOperatingResults(ctx, tenant, reader.visible, 10, firstPage(t, ports.OperatingResultPages))
			expect("经营结果", "SYN-PARCEL-", refsOf(results.Rows, func(row ports.OperatingResultCatalogueRow) string { return row.Scope }), results.Total, reader.keys, err)
			dispositions, err := fixture.operating.ListDirectOperatingDispositions(ctx, tenant, reader.visible, ports.DirectOperatingDispositionFilter{})
			expect("没算出来的包裹", "SYN-PARCEL-", refsOf(dispositions, func(row ports.DirectOperatingDispositionRecord) string { return row.Scope }), int64(len(dispositions)), reader.keys, err)
			allocations, err := fixture.operating.ListCostAllocations(ctx, tenant, reader.visible, 10, firstPage(t, ports.CostAllocationPages))
			expect("成本分摊", "SYN-ALLOC-", refsOf(allocations.Rows, func(row ports.CostAllocationCatalogueRow) string { return row.Allocation }), allocations.Total, reader.allocations, err)
			registered, err := parameters.ListSettlementParameters(ctx, tenant, reader.visible)
			stalled := slices.DeleteFunc(registered, func(row ports.SettlementParameterRow) bool { return row.Register != "billing-stall" })
			expect("停着的计费", "SYN-PARCEL-", refsOf(stalled, func(row ports.SettlementParameterRow) string { return row.Fields["subject"] }), int64(len(stalled)), reader.keys, err)
			withClaims := slices.DeleteFunc(slices.Clone(reader.keys), func(key string) bool { return key == "N" })
			compensated, err := compensations.ListClaimCompensations(ctx, tenant, reader.visible, 10, firstPage(t, ports.ClaimCompensationPages))
			expect("赔付核定", "SYN-COMP-", refsOf(compensated.Rows, func(row ports.ClaimCompensationStanding) string { return row.Compensation.ID().String() }), compensated.Total, withClaims, err)

			for _, key := range []string{"A", "B"} {
				sees := slices.Contains(reader.keys, key)
				if _, found, err := fixture.statement.FindStatementLines(ctx, tenant, reader.visible, "SYN-STMT-"+key); err != nil || found != sees {
					t.Errorf("单 %s 的行 found=%v err=%v，要 %v", key, found, err, sees)
				}
				if estimated, err := estimates.ListPreAcceptanceEstimates(ctx, tenant, reader.visible, "SYN-REQ-"+key); err != nil || (len(estimated) == 1) != sees {
					t.Errorf("委托 %s 的受理前估价 = %d err=%v，要看得见 %v", key, len(estimated), err, sees)
				}
			}
		})
	}
}

func refsOf[Row any](rows []Row, reference func(Row) string) []string {
	var references []string
	for _, row := range rows {
		references = append(references, reference(row))
	}
	return references
}

// Covers: 运营决定指名的每一种对象都认得到客户——自己这家的看得见，别家的与不在册的同答看不见；给新对象起的标识还没有不算看不见，
// 撞上别家已有的算；别的租户的不算在册。
func TestCustomerObjectsAreVisibleOnlyWithinTheReadersCustomers(t *testing.T) {
	fixture := newCatalogueFixture(t)
	fixture.seedCustomerBooks(t, "A", "SYN-ACCOUNT-A")
	fixture.seedCustomerBooks(t, "B", "SYN-ACCOUNT-B")
	fixture.seedMappedFact(t, "SYN-FACT-LOOSE", "", "")
	for _, key := range []string{"A", "B"} {
		fixture.seed(t, `INSERT INTO settlement_accounting.subsequent_inclusion
			(tenant_id, inclusion_id, statement_number, kind, original_period, subsequent_period, charge_id, included_at, content_digest, recorded_at)
			VALUES ($1, $2, $3, 'LATE_CHARGE', '2026-11', '2026-12', $4, $5, 'digest', $5)`,
			catalogueTenant, "SYN-INC-"+key, "SYN-STMT-"+key, "SYN-CHG-"+key, catalogueBaseAt.Add(time.Hour))
	}
	db, err := bentopg.NewDB(fixture.pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	objects, err := adapter.NewCustomerObjects(db)
	if err != nil {
		t.Fatal(err)
	}
	onlyA := domain.NewCustomerVisibility(false, []string{"SYN-ACCOUNT-A"})
	ask := func(tenant string, visible domain.CustomerVisibility, named ...ports.CustomerObject) bool {
		t.Helper()
		answer, err := objects.CustomerObjectsVisible(t.Context(), catalogueTenantID(t, tenant), visible, named)
		if err != nil {
			t.Fatalf("%+v：%v", named, err)
		}
		return answer
	}
	for kind, prefix := range map[ports.CustomerObjectKind]string{
		ports.CustomerObjectAccount: "SYN-SA-", ports.CustomerObjectCharge: "SYN-CHG-", ports.CustomerObjectAdjustment: "SYN-ADJ-",
		ports.CustomerObjectStatement: "SYN-STMT-", ports.CustomerObjectDispute: "SYN-DSP-", ports.CustomerObjectInclusion: "SYN-INC-",
		ports.CustomerObjectFundsFact: "SYN-FACT-", ports.CustomerObjectFundsMapping: "SYN-MAP-SYN-FACT-",
		ports.CustomerObjectFundsApplication: "SYN-APP-", ports.CustomerObjectCompensation: "SYN-COMP-", ports.CustomerObjectClaim: "SYN-CLAIM-",
		ports.CustomerObjectParcel: "SYN-PARCEL-",
	} {
		object := func(key string, proposed bool) ports.CustomerObject {
			if kind == ports.CustomerObjectClaim {
				return ports.CustomerObject{Kind: kind, Reference: "SYN-BATCH", Item: prefix + key, Proposed: proposed}
			}
			return ports.CustomerObject{Kind: kind, Reference: prefix + key, Proposed: proposed}
		}
		for _, expected := range []struct {
			what string
			got  bool
			want bool
		}{
			{"自己这家", ask(catalogueTenant, onlyA, object("A", false)), true},
			{"别家", ask(catalogueTenant, onlyA, object("B", false)), false},
			{"一自己一别家", ask(catalogueTenant, onlyA, object("A", false), object("B", false)), false},
			{"不在册", ask(catalogueTenant, onlyA, object("Z", false)), false},
			{"新起的标识", ask(catalogueTenant, onlyA, object("Z", true)), true},
			{"撞上别家的标识", ask(catalogueTenant, onlyA, object("B", true)), false},
			{"别的租户", ask("tenant-b", onlyA, object("A", false)), false},
			{"什么都没授", ask(catalogueTenant, domain.CustomerVisibility{}, object("A", false)), false},
			{"全部", ask(catalogueTenant, everyCustomer, object("B", false)), true},
		} {
			if expected.got != expected.want {
				t.Errorf("%s 种类 %d：%v，要 %v", expected.what, kind, expected.got, expected.want)
			}
		}
	}
	if ask(catalogueTenant, onlyA, ports.CustomerObject{Kind: ports.CustomerObjectFundsFact, Reference: "SYN-FACT-LOOSE"}) {
		t.Error("还没映射的资金说不出是哪家的，不该看得见")
	}
}
