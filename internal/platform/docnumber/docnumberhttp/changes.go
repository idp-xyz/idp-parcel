package docnumberhttp

import (
	"context"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"net/http"
	"strconv"
	"time"
)

type changePayload struct {
	Immediate      bool   `json:"immediate"`
	Withdraw       bool   `json:"withdraw"`
	ConfirmOverlap bool   `json:"confirmOverlap"`
	Reason         string `json:"reason"`
	Revision       string `json:"revision"`
	Review         string `json:"review"`
}

type withdrawalDetails struct {
	At     time.Time `json:"at"`
	By     string    `json:"by"`
	Reason string    `json:"reason"`
}

func withdrawalBody(w *docnumber.Withdrawal) *withdrawalDetails {
	if w == nil {
		return nil
	}
	return &withdrawalDetails{w.At, w.By, w.Reason}
}

func usageBody(row docnumber.SeriesUsage) seriesUsageDetails {
	usage := seriesUsageDetails{Period: row.Period, Series: []seriesValueDetails{}, LastSequence: row.LastSequence, LastNumber: row.LastNumber, LastIssuedAt: row.LastIssuedAt}
	for _, v := range docnumber.SeriesValues(row.Series) {
		usage.Series = append(usage.Series, seriesValueDetails{Token: string(v.Token), Value: v.Value})
	}
	return usage
}

type usageReader interface {
	FindSeries(context.Context, string, docnumber.UsageQuery) ([]docnumber.SeriesUsage, error)
}

func writeUsage(w http.ResponseWriter, r *http.Request, reader RegisterReader, tenant string) {
	store, ok := reader.(usageReader)
	if !ok {
		writeProblem(w, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	values := r.URL.Query()
	q := docnumber.UsageQuery{Type: docnumber.TypeCode(values.Get("usageType")), Period: values.Get("period"), Series: values.Get("series"), Issuer: values.Get("issuer")}
	if values.Has("offset") {
		n, err := strconv.Atoi(values.Get("offset"))
		if err != nil || n < 0 {
			writeProblem(w, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		q.Offset = n
	}
	rows, err := store.FindSeries(r.Context(), tenant, q)
	if err != nil {
		writeRegistrationFailure(w, err)
		return
	}
	list := []seriesUsageDetails{}
	for _, row := range rows[:min(len(rows), docnumber.UsagePageSize)] {
		list = append(list, usageBody(row))
	}
	writeJSON(w, http.StatusOK, map[string]any{"outcome": "SERIES_USAGE", "usage": list, "more": len(rows) > len(list)})
}
