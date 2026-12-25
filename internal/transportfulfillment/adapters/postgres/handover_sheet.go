package postgres

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// distinctWords 把一列收成不重复、升序、不含空的 text[]，只看各件当前那一版。
func distinctWords(column string) string {
	return `COALESCE(array_agg(DISTINCT ` + column + `) FILTER (WHERE current AND ` + column + ` <> ''), '{}')`
}

// handoverSheetListed 是交接单册的取数来源：同一交接范围收成一行。被更正的版本不计数、不出双方，只留在 objects 里供检索与判看不看得见。
var handoverSheetListed = fmt.Sprintf(`WITH judged AS (
	SELECT handover.*, NOT EXISTS (
	           SELECT 1 FROM transport_fulfillment.transport_handover AS successor
	            WHERE successor.tenant_id = handover.tenant_id AND successor.object_ref = handover.object_ref
	              AND successor.scope_ref = handover.scope_ref AND successor.corrects_version = handover.handover_version) AS current,
	       entry.entered_by, entry.original_ref
	  FROM transport_fulfillment.transport_handover AS handover
	  LEFT JOIN transport_fulfillment.transport_handover_manual_entry AS entry
	    ON entry.tenant_id = handover.tenant_id AND entry.object_ref = handover.object_ref AND entry.scope_ref = handover.scope_ref
	   AND entry.handover_version = handover.handover_version
	 WHERE handover.tenant_id = $1
), sheets AS (
	SELECT scope_ref, max(judged_at) FILTER (WHERE current) AS judged_at, array_agg(DISTINCT object_ref) AS objects,
	       count(*) FILTER (WHERE current AND verdict = '%[1]s') AS handed_over,
	       count(*) FILTER (WHERE current AND verdict = '%[2]s') AS refused,
	       count(*) FILTER (WHERE current AND verdict = '%[3]s') AS pending,
	       %[4]s AS released_by, %[5]s AS received_by, %[6]s AS releasing_nodes, %[7]s AS receiving_nodes, %[8]s AS onward_nodes,
	       %[9]s AS service_actions, %[10]s AS segments, %[11]s AS entered_by, %[12]s AS originals
	  FROM judged
	 GROUP BY scope_ref
), listed AS (
	SELECT sheets.*,
	       CASE WHEN pending > 0 THEN '%[13]s' WHEN refused > 0 THEN '%[14]s' ELSE '%[15]s' END AS standing,
	       concat_ws(' ', scope_ref, array_to_string(objects, ' '), array_to_string(released_by, ' '), array_to_string(received_by, ' '),
	                 array_to_string(segments, ' '), array_to_string(originals, ' ')) AS searched
	  FROM sheets
)`,
	domain.ObjectHandedOver, domain.HandoverRefused, domain.HandoverPendingConfirmation,
	distinctWords("released_by"), distinctWords("received_by"), distinctWords("releasing_node"), distinctWords("receiving_node"),
	distinctWords("onward_node"), distinctWords("declared_segment_service_action"), distinctWords("declared_segment"),
	distinctWords("entered_by"), distinctWords("original_ref"),
	ports.HandoverSheetPending, ports.HandoverSheetRefused, ports.HandoverSheetHandedOver)

var handoverSheetPages = ports.HandoverSheetPages.MustBind(cataloguepage.Columns{
	Sorts:       map[string]string{"judgedAt": "judged_at"},
	Identity:    []string{"scope_ref"},
	Filters:     map[string]string{"standing": "standing", ports.HandoverSheetFilter: "scope_ref", ports.ObjectFilter: "objects"},
	MultiValued: []string{ports.ObjectFilter},
	Keyword:     []string{"searched"},
})

// ListHandoverSheets 上列交接单，缺省最近判的在前。单上有一件看不见，这张单就不列：不给半份件数，与交接范围汇总同一口径。
func (catalogue *ReviewCatalogue) ListHandoverSheets(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.HandoverSheetRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.HandoverSheetRow], error) {
		return cataloguepage.Result[ports.HandoverSheetRow]{}, fmt.Errorf("list handover sheets: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()}, customerscope.EachObject("objects"))
	plan, err := handoverSheetPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit,
		handoverSheetListed+" "+plan.CountSQL("listed"),
		handoverSheetListed+" "+plan.PageSQL(
			`scope_ref, standing, judged_at, handed_over + refused + pending, handed_over, refused, pending,
			 released_by, received_by, releasing_nodes, receiving_nodes, onward_nodes, service_actions, segments, entered_by, originals`, "listed"),
		scanHandoverSheet,
		func(row ports.HandoverSheetRow, _ string) cataloguepage.Position {
			return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.JudgedAt), Identity: []string{row.Scope}}
		})
	if err != nil {
		return fail(err)
	}
	if page, err = withListedFacets(ctx, querier, handoverSheetPages, handoverSheetListed, query, base, args, page); err != nil {
		return fail(err)
	}
	return page, nil
}

func scanHandoverSheet(scanned pgx.Row) (ports.HandoverSheetRow, error) {
	var row ports.HandoverSheetRow
	if err := scanned.Scan(&row.Scope, &row.Standing, &row.JudgedAt, &row.Objects, &row.HandedOver, &row.Refused, &row.Pending,
		&row.ReleasedBy, &row.ReceivedBy, &row.ReleasingNodes, &row.ReceivingNodes, &row.OnwardNodes, &row.ServiceActions, &row.Segments,
		&row.EnteredBy, &row.Originals); err != nil {
		return ports.HandoverSheetRow{}, err
	}
	row.JudgedAt = row.JudgedAt.UTC()
	return row, nil
}
