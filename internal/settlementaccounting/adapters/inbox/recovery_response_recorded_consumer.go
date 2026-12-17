package sainbox

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/platform/inboxconsume"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// recoveryResponseConsumerName 是 inbox 键上的稳定名；改名等于换消费者。
const recoveryResponseConsumerName = "settlement-accounting/record-recovery-acknowledgement"

// RecoveryResponseRecordedEventType 是追偿那一侧交来的对方定论。消费方自己写出这个字符串，理由同 BuyEvaluationRecordedEventType。
const RecoveryResponseRecordedEventType eventing.EventType = "visibility-exception.recovery-response.recorded"

// RecoveryVerdictRecorder 是本消费者转交的处理方；实现是 application.RecordRecoveryAcknowledgementHandler。
type RecoveryVerdictRecorder interface {
	Record(ctx context.Context, verdict application.RecoveryVerdict) error
}

// RecoveryResponseRecordedConsumer 把对方的定论记成要收的钱，或把先前认可的收回。
type RecoveryResponseRecordedConsumer struct {
	gate *inboxconsume.Gate[application.RecoveryVerdict]
}

func NewRecoveryResponseRecordedConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	recorder RecoveryVerdictRecorder,
) (*RecoveryResponseRecordedConsumer, error) {
	if transactor == nil || store == nil || recorder == nil {
		return nil, fmt.Errorf("settlement accounting inbox: recovery response consumer dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[application.RecoveryVerdict]{
		Transactor:     transactor,
		Store:          store,
		Name:           recoveryResponseConsumerName,
		EventType:      RecoveryResponseRecordedEventType,
		Decode:         decodeRecoveryVerdict,
		Handle:         recorder.Record,
		UnexpectedType: "settlement accounting inbox",
		HandleVerb:     "record recovery acknowledgement",
	})
	if err != nil {
		return nil, err
	}
	return &RecoveryResponseRecordedConsumer{gate: gate}, nil
}

// Consume 处理一份投递。舞步在 inboxconsume。
func (consumer *RecoveryResponseRecordedConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

// decodeRecoveryVerdict 译载荷。缺一格、或认可与金额对不上即毒丸：重投同样内容不会长出字段来。
func decodeRecoveryVerdict(payload []byte) (application.RecoveryVerdict, error) {
	none := application.RecoveryVerdict{}
	var body struct {
		TenantID       string    `json:"tenantId"`
		Matter         string    `json:"matter"`
		Parcel         string    `json:"parcel"`
		Counterparty   string    `json:"counterparty"`
		LegalEntity    string    `json:"legalEntity"`
		Response       int       `json:"response"`
		Answer         string    `json:"answer"`
		Reference      string    `json:"reference"`
		Currency       string    `json:"currency"`
		AcceptedMinor  int64     `json:"acceptedMinor"`
		AmountSequence int       `json:"amountSequence"`
		RespondedAt    time.Time `json:"respondedAt"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return none, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	var accepted bool
	switch body.Answer {
	case "ACCEPTED", "PARTIALLY_ACCEPTED":
		accepted = true
	case "REJECTED":
	default:
		return none, fmt.Errorf("%w: recovery answer %q is not a verdict", ErrPoisonEnvelope, body.Answer)
	}
	stated := body.Currency != "" && body.AcceptedMinor > 0 && body.AmountSequence > 0
	empty := body.Currency == "" && body.AcceptedMinor == 0 && body.AmountSequence == 0
	if body.Response <= 0 || body.Reference == "" || body.RespondedAt.IsZero() || (accepted && !stated) || (!accepted && !empty) {
		return none, fmt.Errorf("%w: recovery response is incomplete", ErrPoisonEnvelope)
	}
	verdict := application.RecoveryVerdict{
		Response: body.Response, Reference: body.Reference, Currency: body.Currency, AcceptedMinor: body.AcceptedMinor,
		AmountSequence: body.AmountSequence, RespondedAt: body.RespondedAt,
	}
	var err error
	if verdict.TenantID, err = domain.NewTenantID(body.TenantID); err != nil {
		return none, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if verdict.Matter, err = domain.NewRecoveryMatterReference(body.Matter); err != nil {
		return none, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if verdict.Parcel, err = domain.NewParcelReference(body.Parcel); err != nil {
		return none, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if verdict.Counterparty, err = domain.NewRecoveryCounterpartyReference(body.Counterparty); err != nil {
		return none, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if verdict.LegalEntity, err = domain.NewLegalEntityReference(body.LegalEntity); err != nil {
		return none, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	return verdict, nil
}
