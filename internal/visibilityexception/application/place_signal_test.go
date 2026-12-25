package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// placementBook 是归案编排的四只缝合在一处的替身：发作期册、信号与案件的对应、案件册与取号。calls 记下先后，证先锁后读。
type placementBook struct {
	*endingBook
	*caseStoreDouble
	links    map[string]domain.CaseSignal
	calls    []string
	issue    ports.DocumentNumberIssue
	next     int
	saveErr  error
	operator string
	accounts map[string]string
}

// FindCustomerAccount 照 accounts 答：没写的认不出，写着「几家」的有几个账户都认它，写着「读不动」的没答成。
func (book *placementBook) FindCustomerAccount(_ context.Context, _ domain.TenantID, parcel domain.TrackedParcelReference) (domain.CustomerAccountReference, bool, error) {
	none := domain.CustomerAccountReference{}
	switch account := book.accounts[parcel.String()]; account {
	case "":
		return none, false, nil
	case "几家":
		return none, false, ports.ErrAmbiguousCustomerAccount
	case "读不动":
		return none, false, errors.New("down")
	default:
		owner, err := domain.NewCustomerAccountReference(account)
		return owner, err == nil, err
	}
}

func (book *placementBook) LockSignal(_ context.Context, _ domain.TenantID, episode domain.EpisodeID) error {
	book.calls = append(book.calls, "lock signal "+episode.String())
	return nil
}

func (book *placementBook) CaseOfSignal(_ context.Context, _ domain.TenantID, episode domain.EpisodeID) (domain.CaseSignal, bool, error) {
	book.calls = append(book.calls, "case of "+episode.String())
	link, found := book.links[episode.String()]
	return link, found, nil
}

func (book *placementBook) SaveEstablished(_ context.Context, tenant domain.TenantID, exceptionCase *domain.ExceptionCase, link domain.CaseSignal) error {
	if book.saveErr != nil {
		return book.saveErr
	}
	book.byKey[caseKey(tenant, exceptionCase.ID())] = exceptionCase
	book.links[link.Episode().String()], book.operator = link, link.LinkedBy()
	return nil
}

func (book *placementBook) SaveAttached(_ context.Context, _ domain.TenantID, link domain.CaseSignal) error {
	book.links[link.Episode().String()] = link
	return nil
}

func (book *placementBook) NextCaseID(context.Context) (domain.CaseID, error) {
	book.next++
	return domain.NewCaseID("case-new")
}

func (book *placementBook) IssueCaseNumber(context.Context, domain.TenantID) (ports.DocumentNumberIssue, error) {
	return book.issue, nil
}

// Covers: 人给一条信号定去处——立案必带交给哪个组与缘故；选了自己接着办的，案件立起就在处理中、首次响应时刻就是立案时刻，没选的
// 停在待响应；同一条信号再立答已归到案件并交回那件；单据号撞号什么也不落；先锁这一期再看它归了哪件。并进已有案件要那件还在
// 办：关了的、不在册的各答各的；不在册的那一期答信号不在册；别家客户的、认不出是哪家的不收，也不交回那件案件。
func TestPlacingASignal(t *testing.T) {
	openedAt := time.Date(2026, 11, 13, 1, 0, 0, 0, time.UTC)
	type fixture struct {
		handler *application.PlaceSignalHandler
		book    *placementBook
		tenant  domain.TenantID
		episode *domain.SignalEpisode
	}
	prepare := func(t *testing.T) fixture {
		t.Helper()
		episode := openEpisodeForEnding(t, openedAt)
		cases := newCaseFixture(t)
		book := &placementBook{
			endingBook:      &endingBook{episode: episode},
			caseStoreDouble: cases.store,
			links:           map[string]domain.CaseSignal{},
			issue:           ports.DocumentNumberIssue{Outcome: ports.DocumentNumberAssigned, Number: "EXC-7"},
			accounts:        map[string]string{},
		}
		handler, err := application.NewPlaceSignalHandler(application.PlaceSignalDeps{
			Episodes: book.endingBook, Signals: book, Cases: cases.store, Customers: book, Identities: book, CaseNumbers: book, Clock: fixedClock{at: caseDecidedAt},
		})
		if err != nil {
			t.Fatal(err)
		}
		cases.seed(t, cases.tenant, "case-open")
		closed := cases.seed(t, cases.tenant, "case-closed")
		if err := cases.store.byKey[caseKey(cases.tenant, closed)].Close("已恢复", caseDecidedAt); err != nil {
			t.Fatal(err)
		}
		return fixture{handler: handler, book: book, tenant: cases.tenant, episode: episode}
	}
	team := mustValue(t, domain.NewResponsibleTeamReference, "team-1")
	establish := func(f fixture) application.EstablishCaseCommand {
		snapshot := f.episode.Snapshot()
		return application.EstablishCaseCommand{
			TenantID: f.tenant, Parcel: snapshot.Parcel, Kind: snapshot.Kind, Episode: snapshot.ID,
			Team: team, Grounds: " 收件人说没收到 ", Operator: "https://issuer#alice",
		}
	}
	attach := func(f fixture, id string) application.AttachSignalCommand {
		snapshot := f.episode.Snapshot()
		return application.AttachSignalCommand{
			TenantID: f.tenant, Parcel: snapshot.Parcel, Kind: snapshot.Kind, Episode: snapshot.ID,
			Case: mustValue(t, domain.NewCaseID, id), Grounds: "同一班车", Operator: "https://issuer#alice",
		}
	}

	t.Run("立案后等那个组接单", func(t *testing.T) {
		f := prepare(t)
		result, err := f.handler.Establish(t.Context(), establish(f))
		if err != nil || result.Outcome() != application.SignalCaseEstablished {
			t.Fatalf("outcome = %s err = %v", result.Outcome(), err)
		}
		standing, present := result.Case()
		if !present || standing.Phase() != domain.CaseAwaitingResponse || standing.Root() != f.episode.Snapshot().Parcel {
			t.Fatalf("立的案件 = %+v", standing)
		}
		link := f.book.links[f.episode.Snapshot().ID.String()]
		if link.Linkage() != domain.CaseEstablishedForSignal || link.Grounds() != "收件人说没收到" || link.LinkedBy() != "https://issuer#alice" {
			t.Fatalf("对应 = %+v", link)
		}
		if f.book.calls[0] != "lock signal "+f.episode.Snapshot().ID.String() {
			t.Fatalf("先后 = %v, want 先锁这一期", f.book.calls)
		}
		again, err := f.handler.Establish(t.Context(), establish(f))
		if err != nil || again.Outcome() != application.SignalAlreadyPlaced {
			t.Fatalf("再立 outcome = %s err = %v", again.Outcome(), err)
		}
		if held, present := again.Case(); !present || held.ID() != standing.ID() || again.Grounds() != "收件人说没收到" || f.book.next != 1 {
			t.Fatalf("再立交回 %+v 缘故 %q, 签了 %d 个标识", held, again.Grounds(), f.book.next)
		}
	})
	t.Run("立案的人接着办", func(t *testing.T) {
		f := prepare(t)
		command := establish(f)
		command.TakeUp = true
		result, err := f.handler.Establish(t.Context(), command)
		standing, _ := result.Case()
		if err != nil || standing.Phase() != domain.CaseInProgress || !standing.FirstResponseAt().Equal(caseDecidedAt) {
			t.Fatalf("案件 = %+v err = %v", standing, err)
		}
	})
	t.Run("缺缘故或缺组不受理", func(t *testing.T) {
		f := prepare(t)
		blank, teamless := establish(f), establish(f)
		blank.Grounds, teamless.Team = "  ", domain.ResponsibleTeamReference{}
		for _, command := range []application.EstablishCaseCommand{blank, teamless} {
			if result, err := f.handler.Establish(t.Context(), command); err != nil || result.Outcome() != application.PlaceSignalNotAccepted {
				t.Fatalf("outcome = %s err = %v", result.Outcome(), err)
			}
		}
	})
	t.Run("撞号什么也不落", func(t *testing.T) {
		f := prepare(t)
		f.book.issue = ports.DocumentNumberIssue{Outcome: ports.DocumentNumberingRuleCollision, Template: "EXC-{n}"}
		result, err := f.handler.Establish(t.Context(), establish(f))
		if err != nil || result.Outcome() != application.PlacedCaseNumberingCollided || len(f.book.links) != 0 {
			t.Fatalf("outcome = %s err = %v links = %v", result.Outcome(), err, f.book.links)
		}
	})
	t.Run("落库不成答未决", func(t *testing.T) {
		f := prepare(t)
		f.book.saveErr = errors.New("down")
		if result, err := f.handler.Establish(t.Context(), establish(f)); err != nil || result.Outcome() != application.PlaceSignalUndecided {
			t.Fatalf("outcome = %s err = %v", result.Outcome(), err)
		}
	})
	t.Run("并进已有案件", func(t *testing.T) {
		f := prepare(t)
		for id, want := range map[string]application.PlaceSignalOutcome{
			"case-gone": application.PlacedCaseNotFound, "case-closed": application.PlacedCaseClosed,
		} {
			if result, err := f.handler.Attach(t.Context(), attach(f, id)); err != nil || result.Outcome() != want {
				t.Fatalf("%s outcome = %s err = %v, want %s", id, result.Outcome(), err, want)
			}
		}
		stranger := attach(f, "case-open")
		stranger.Episode = mustValue(t, domain.NewEpisodeID, "episode-gone")
		if result, err := f.handler.Attach(t.Context(), stranger); err != nil || result.Outcome() != application.PlacedSignalNotFound {
			t.Fatalf("不在册的一期 outcome = %s err = %v", result.Outcome(), err)
		}
		result, err := f.handler.Attach(t.Context(), attach(f, "case-open"))
		if err != nil || result.Outcome() != application.SignalCaseAttached {
			t.Fatalf("outcome = %s err = %v", result.Outcome(), err)
		}
		if calls := f.book.caseStoreDouble.calls; calls[len(calls)-2] != "lock case-open" || calls[len(calls)-1] != "find case-open" {
			t.Fatalf("案件册的先后 = %v, want 先锁后读", calls)
		}
		if again, err := f.handler.Attach(t.Context(), attach(f, "case-open")); err != nil || again.Outcome() != application.SignalAlreadyPlaced {
			t.Fatalf("再并 outcome = %s err = %v", again.Outcome(), err)
		}
	})
	t.Run("别家客户的案件并不进", func(t *testing.T) {
		for name, test := range map[string]struct {
			mine, theirs string
			want         application.PlaceSignalOutcome
		}{
			"两家的":      {"customer-1", "customer-2", application.PlacedCaseOfAnotherCustomer},
			"有一边认不出":   {"customer-1", "", application.PlacedCaseOfAnotherCustomer},
			"两边都认不出":   {"", "", application.PlacedCaseOfAnotherCustomer},
			"几个账户都认它的": {"几家", "customer-1", application.PlacedCaseOfAnotherCustomer},
			"归属读不动":    {"customer-1", "读不动", application.PlaceSignalUndecided},
			"同一家的":     {"customer-2", "customer-2", application.SignalCaseAttached},
		} {
			f := prepare(t)
			command := attach(f, "case-open")
			held := f.book.caseStoreDouble.byKey[caseKey(f.tenant, command.Case)].Snapshot()
			held.Root = mustValue(t, domain.NewTrackedParcelReference, "parcel-elsewhere")
			elsewhere, err := domain.RehydrateCase(held)
			if err != nil {
				t.Fatal(err)
			}
			f.book.caseStoreDouble.byKey[caseKey(f.tenant, command.Case)] = elsewhere
			f.book.accounts = map[string]string{command.Parcel.String(): test.mine, "parcel-elsewhere": test.theirs}
			result, err := f.handler.Attach(t.Context(), command)
			if err != nil || result.Outcome() != test.want {
				t.Errorf("%s outcome = %s err = %v, want %s", name, result.Outcome(), err, test.want)
			}
			if _, linked := f.book.links[command.Episode.String()]; linked != (test.want == application.SignalCaseAttached) {
				t.Errorf("%s 留下的对应 = %v", name, linked)
			}
			if _, shown := result.Case(); shown && test.want == application.PlacedCaseOfAnotherCustomer {
				t.Errorf("%s 把别家的案件交了回来", name)
			}
		}
	})
}
