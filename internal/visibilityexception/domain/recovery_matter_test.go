package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

var recoveryOpenedAt = time.Date(2026, 8, 12, 10, 0, 0, 0, time.UTC)

const recoveryClerk = "operator-recovery"

func recoverySpec(t *testing.T) domain.RecoveryMatterSpec {
	t.Helper()
	return domain.RecoveryMatterSpec{
		ID:           mustValue(t, domain.NewRecoveryMatterID, "recovery-1"),
		Parcel:       mustValue(t, domain.NewTrackedParcelReference, "parcel-1"),
		Kind:         mustValue(t, domain.NewClaimKindReference, "LOSS"),
		Counterparty: mustValue(t, domain.NewCounterpartyReference, "carrier-1"),
		Agreement:    mustValue(t, domain.NewLiabilityBasisReference, "SYN-AGREEMENT-1/v3"),
		LegalEntity:  mustValue(t, domain.NewLegalEntityReference, "entity-cn-1"),
		OpenedBy:     recoveryClerk,
		OpenedAt:     recoveryOpenedAt,
	}
}

func openMatter(t *testing.T) *domain.RecoveryMatter {
	t.Helper()
	matter, err := domain.OpenRecoveryMatter(recoverySpec(t))
	if err != nil {
		t.Fatalf("open recovery matter: %v", err)
	}
	return matter
}

func after(hours int) time.Time { return recoveryOpenedAt.Add(time.Duration(hours) * time.Hour) }

// act 记一步，发生与记下同一刻；新提出的自带渠道与内容。
func act(t *testing.T, matter *domain.RecoveryMatter, kind domain.RecoveryStepKind, milestone domain.RecoveryMilestone, attempt, hours int) {
	t.Helper()
	if err := matter.RecordAction(recoveryAction(kind, milestone, attempt, hours)); err != nil {
		t.Fatalf("record %s/%s: %v", kind, milestone, err)
	}
}

func recoveryAction(kind domain.RecoveryStepKind, milestone domain.RecoveryMilestone, attempt, hours int) domain.RecoveryAction {
	return domain.RecoveryAction{
		Kind: kind, Milestone: milestone, Attempt: attempt, Channel: "邮件", Content: "索赔函与签收异常照片",
		OccurredAt: after(hours), RecordedBy: recoveryClerk, RecordedAt: after(hours),
	}
}

func recoveryResponse(answer domain.RecoveryAnswer, acceptedMinor int64, hours int) domain.RecoveryResponse {
	return domain.RecoveryResponse{
		Answer: answer, Reference: "来函-001", AcceptedMinor: acceptedMinor,
		RespondedAt: after(hours), RecordedBy: recoveryClerk, RecordedAt: after(hours),
	}
}

func answer(t *testing.T, matter *domain.RecoveryMatter, word domain.RecoveryAnswer, acceptedMinor int64, hours int) {
	t.Helper()
	if err := matter.RecordResponse(recoveryResponse(word, acceptedMinor, hours)); err != nil {
		t.Fatalf("record answer %s: %v", word, err)
	}
}

func learnAmount(t *testing.T, matter *domain.RecoveryMatter, sequence int, totalMinor int64) {
	t.Helper()
	if err := matter.LearnAmount(domain.RecoveryAmount{Sequence: sequence, Currency: "CNY", TotalMinor: totalMinor, DecidedAt: after(1)}); err != nil {
		t.Fatalf("learn amount: %v", err)
	}
}

func learnCollection(t *testing.T, matter *domain.RecoveryMatter, amountMinor int64, hours int) {
	t.Helper()
	if err := matter.LearnCollection(domain.RecoveryCollection{AmountMinor: amountMinor, AsOf: after(hours)}); err != nil {
		t.Fatalf("learn collection: %v", err)
	}
}

func expectStage(t *testing.T, matter *domain.RecoveryMatter, want domain.RecoveryStage) {
	t.Helper()
	if got := matter.Stage(); got != want {
		t.Fatalf("走到 %s，want %s", got, want)
	}
}

// expectStageSince 钉从哪一刻起停在这一步。
func expectStageSince(t *testing.T, matter *domain.RecoveryMatter, hours int) {
	t.Helper()
	if got := matter.StageSince(); !got.Equal(after(hours)) {
		t.Fatalf("%s 从 %s 起，want %s", matter.Stage(), got, after(hours))
	}
}

// Covers: VE CONTEXT「无需等待客户提出索赔」「按责任相对方和责任依据分别固定」——没有索赔、没有案件照样立得起；凭什么追与钱归哪个主体
// 缺一不可；索赔的两半要么都在要么都不在。
func TestARecoveryMatterStandsOnItsOwnBasis(t *testing.T) {
	matter := openMatter(t)
	if _, fromClaim := matter.Claim(); fromClaim {
		t.Fatal("没有索赔的追偿带出了索赔")
	}
	if _, fromCase := matter.Case(); fromCase {
		t.Fatal("没有案件的追偿带出了案件")
	}
	if matter.Revision() != 1 {
		t.Fatalf("刚立的一项 revision = %d", matter.Revision())
	}

	withoutAgreement := recoverySpec(t)
	withoutAgreement.Agreement = domain.LiabilityBasisReference{}
	withoutAgreement.Grounds = "  货运险保单 SYN-POLICY-1  "
	insured, err := domain.OpenRecoveryMatter(withoutAgreement)
	if err != nil {
		t.Fatalf("凭保单追：%v", err)
	}
	if _, backed := insured.Agreement(); backed || insured.Grounds() != "货运险保单 SYN-POLICY-1" {
		t.Fatalf("凭保单追的一项 = %q", insured.Grounds())
	}

	for name, spoil := range map[string]func(*domain.RecoveryMatterSpec){
		"没说凭什么追": func(spec *domain.RecoveryMatterSpec) {
			spec.Agreement, spec.Grounds = domain.LiabilityBasisReference{}, "   "
		},
		"没说归哪个主体": func(spec *domain.RecoveryMatterSpec) { spec.LegalEntity = domain.LegalEntityReference{} },
		"没说向谁追":   func(spec *domain.RecoveryMatterSpec) { spec.Counterparty = domain.CounterpartyReference{} },
		"没说哪种损失":  func(spec *domain.RecoveryMatterSpec) { spec.Kind = domain.ClaimKindReference{} },
		"没说谁立的":   func(spec *domain.RecoveryMatterSpec) { spec.OpenedBy = " " },
		"索赔只有一半": func(spec *domain.RecoveryMatterSpec) {
			spec.Claim.Batch = mustValue(t, domain.NewClaimBatchReference, "batch-1")
		},
	} {
		spec := recoverySpec(t)
		spoil(&spec)
		if _, err := domain.OpenRecoveryMatter(spec); !errors.Is(err, domain.ErrInvalidRecovery) {
			t.Errorf("%s：err = %v", name, err)
		}
	}
}

// Covers: VE CONTEXT「失败可重试、每次保留」——没发出去的与没送到的都留着，再提一次由系统编成下一次；通知与索赔各编各的。
func TestEveryAttemptIsKeptAndNumberedPerStep(t *testing.T) {
	matter := openMatter(t)
	act(t, matter, domain.PreliminaryNotice, domain.RecoverySubmissionFailed, 0, 1)
	act(t, matter, domain.PreliminaryNotice, domain.RecoverySubmitted, 0, 2)
	act(t, matter, domain.PreliminaryNotice, domain.RecoveryDeliveryFailed, 2, 3)
	act(t, matter, domain.PreliminaryNotice, domain.RecoverySubmitted, 0, 4)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 5)

	var got []int
	for _, action := range matter.Actions() {
		got = append(got, action.Attempt)
	}
	for index, want := range []int{1, 2, 2, 3, 1} {
		if got[index] != want {
			t.Fatalf("第几次 = %v", got)
		}
	}
	if matter.Revision() != 6 {
		t.Fatalf("五步之后 revision = %d", matter.Revision())
	}
}

// 后续的几步要指着发出去过、还没到头的那一次；同一步不记两遍，也不能早于它前面那一步。
func TestAFollowUpStepNeedsAnAttemptThatIsStillGoing(t *testing.T) {
	matter := openMatter(t)
	refused := func(name string, action domain.RecoveryAction, want error) {
		t.Helper()
		if err := matter.RecordAction(action); !errors.Is(err, want) {
			t.Fatalf("%s：err = %v", name, err)
		}
	}
	refused("没发出去过就说送到", recoveryAction(domain.FormalAssertion, domain.RecoveryDelivered, 1, 1), domain.ErrRecoveryAttemptUnknown)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmissionFailed, 0, 1)
	refused("没发出去的那一次说送到", recoveryAction(domain.FormalAssertion, domain.RecoveryDelivered, 1, 2), domain.ErrRecoveryAttemptUnknown)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 4)
	refused("送到早于发出", recoveryAction(domain.FormalAssertion, domain.RecoveryDelivered, 2, 3), domain.ErrInvalidRecoveryAction)
	act(t, matter, domain.FormalAssertion, domain.RecoveryDelivered, 2, 5)
	refused("送到记两遍", recoveryAction(domain.FormalAssertion, domain.RecoveryDelivered, 2, 6), domain.ErrRecoveryAttemptUnknown)
	refused("送到之后又说没送到", recoveryAction(domain.FormalAssertion, domain.RecoveryDeliveryFailed, 2, 6), domain.ErrRecoveryAttemptUnknown)
	act(t, matter, domain.FormalAssertion, domain.RecoveryAcknowledged, 2, 7)
	refused("确认收到之后再记", recoveryAction(domain.FormalAssertion, domain.RecoveryDeliveryFailed, 2, 8), domain.ErrRecoveryAttemptUnknown)

	blank := recoveryAction(domain.FormalAssertion, domain.RecoverySubmitted, 0, 9)
	blank.Content = " "
	refused("没说提了什么", blank, domain.ErrInvalidRecoveryAction)
	future := recoveryAction(domain.FormalAssertion, domain.RecoverySubmitted, 0, 9)
	future.OccurredAt = after(10)
	refused("发生在记下之后", future, domain.ErrInvalidRecoveryAction)
}

func enteredDeadline(kind domain.RecoveryStepKind, hours int, metBy domain.RecoveryReceipt) domain.RecoveryDeadline {
	return domain.RecoveryDeadline{
		Kind: kind, At: after(hours), MetBy: metBy, Source: domain.RecoveryDeadlineEntered, Basis: "合同第 9 条",
		RecordedBy: recoveryClerk, RecordedAt: recoveryOpenedAt,
	}
}

// Covers: VE CONTEXT「哪个节点满足期限由协议定」——协议要求送到才算的，只发出去不算；期限过后才做到的也不算。直接正式提出索赔的，先通知那
// 一步也算做到了。
func TestADeadlineIsMetByTheMilestoneTheAgreementNames(t *testing.T) {
	matter := openMatter(t)
	if err := matter.SetDeadline(enteredDeadline(domain.PreliminaryNotice, 24, domain.RecoveryCountsWhenDelivered)); err != nil {
		t.Fatal(err)
	}
	if err := matter.SetDeadline(enteredDeadline(domain.FormalAssertion, 72, domain.RecoveryCountsWhenSent)); err != nil {
		t.Fatal(err)
	}
	due := func(want domain.RecoveryStepKind) {
		t.Helper()
		next, any := matter.NextDeadline()
		if !any || next.Kind != want {
			t.Fatalf("下一个期限 = %v %s，want %s", any, next.Kind, want)
		}
	}
	due(domain.PreliminaryNotice)
	act(t, matter, domain.PreliminaryNotice, domain.RecoverySubmitted, 0, 2)
	due(domain.PreliminaryNotice)
	act(t, matter, domain.PreliminaryNotice, domain.RecoveryDelivered, 1, 3)
	due(domain.FormalAssertion)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 80)
	// 过了期限才提：如实说没赶上，事项照样在等对方答复，不由系统认定追不了。
	due(domain.FormalAssertion)
	expectStage(t, matter, domain.RecoveryAwaitingAnswer)

	direct := openMatter(t)
	if err := direct.SetDeadline(enteredDeadline(domain.PreliminaryNotice, 24, domain.RecoveryCountsWhenSent)); err != nil {
		t.Fatal(err)
	}
	act(t, direct, domain.FormalAssertion, domain.RecoverySubmitted, 0, 2)
	if _, any := direct.NextDeadline(); any {
		t.Fatal("直接正式提出索赔之后还在等通知")
	}
}

// Covers: VE CONTEXT「延期要对方有权确认才生效并形成新期限版本」——延期要写对方的确认，只往后延，做到哪一步算数不变；先前那一版留着。
func TestAnExtensionIsANewVersionOfTheDeadline(t *testing.T) {
	matter := openMatter(t)
	extension := domain.RecoveryDeadline{
		Kind: domain.FormalAssertion, At: after(96), Source: domain.RecoveryDeadlineExtended, Basis: "对方回函 SYN-REPLY-7",
		RecordedBy: recoveryClerk, RecordedAt: after(5),
	}
	if err := matter.SetDeadline(extension); !errors.Is(err, domain.ErrRecoveryDeadlineAbsent) {
		t.Fatalf("没有期限可延：err = %v", err)
	}
	if err := matter.SetDeadline(enteredDeadline(domain.FormalAssertion, 72, domain.RecoveryCountsWhenDelivered)); err != nil {
		t.Fatal(err)
	}
	earlier := extension
	earlier.At = after(48)
	if err := matter.SetDeadline(earlier); !errors.Is(err, domain.ErrRecoveryDeadlineNotLater) {
		t.Fatalf("往前延：err = %v", err)
	}
	unconfirmed := extension
	unconfirmed.Basis = ""
	if err := matter.SetDeadline(unconfirmed); !errors.Is(err, domain.ErrInvalidRecoveryDeadline) {
		t.Fatalf("没有对方确认：err = %v", err)
	}
	if err := matter.SetDeadline(extension); err != nil {
		t.Fatal(err)
	}
	current, _ := matter.DeadlineOf(domain.FormalAssertion)
	if !current.At.Equal(after(96)) || current.MetBy != domain.RecoveryCountsWhenDelivered {
		t.Fatalf("延期之后 = %+v", current)
	}
	if kept := matter.Deadlines(); len(kept) != 2 || !kept[0].At.Equal(after(72)) {
		t.Fatalf("先前那一版没留着：%+v", kept)
	}
}

// 照协议算的期限要说得出从哪天数起、数了几天；人填的不带这几格。
func TestAComputedDeadlineSaysHowItWasCounted(t *testing.T) {
	matter := openMatter(t)
	computed := enteredDeadline(domain.FormalAssertion, 72, domain.RecoveryCountsWhenSent)
	computed.Source = domain.RecoveryDeadlineFromAgreement
	if err := matter.SetDeadline(computed); !errors.Is(err, domain.ErrInvalidRecoveryDeadline) {
		t.Fatalf("没说怎么算的：err = %v", err)
	}
	computed.Start, computed.StartedAt, computed.Days = domain.RecoveryStartsFromService, after(-48), 30
	if err := matter.SetDeadline(computed); err != nil {
		t.Fatal(err)
	}
	entered := enteredDeadline(domain.FormalAssertion, 72, domain.RecoveryCountsWhenSent)
	entered.Days = 30
	if err := matter.SetDeadline(entered); !errors.Is(err, domain.ErrInvalidRecoveryDeadline) {
		t.Fatalf("人填的带了天数：err = %v", err)
	}
}

// Covers: VE CONTEXT「响应不是金额」「认可≠到账」——走到哪一步由金额、提出、答复与到账推出来。
func TestTheStageFollowsWhatHappened(t *testing.T) {
	matter := openMatter(t)
	expectStage(t, matter, domain.RecoveryAmountPending)
	expectStageSince(t, matter, 0)
	learnAmount(t, matter, 1, 50000)
	expectStage(t, matter, domain.RecoveryToClaim)
	expectStageSince(t, matter, 1)
	act(t, matter, domain.PreliminaryNotice, domain.RecoverySubmitted, 0, 2)
	expectStage(t, matter, domain.RecoveryToClaim)
	expectStageSince(t, matter, 1)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 3)
	expectStage(t, matter, domain.RecoveryAwaitingAnswer)
	expectStageSince(t, matter, 3)
	act(t, matter, domain.FormalAssertion, domain.RecoveryDeliveryFailed, 1, 4)
	expectStage(t, matter, domain.RecoveryToClaim)
	expectStageSince(t, matter, 4)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 5)
	answer(t, matter, domain.RecoveryUnderReview, 0, 6)
	expectStage(t, matter, domain.RecoveryAwaitingAnswer)
	expectStageSince(t, matter, 5)
	answer(t, matter, domain.RecoveryMoreInformation, 0, 7)
	expectStage(t, matter, domain.RecoveryMaterialsWanted)
	expectStageSince(t, matter, 7)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 8)
	expectStage(t, matter, domain.RecoveryAwaitingAnswer)
	expectStageSince(t, matter, 8)
	answer(t, matter, domain.RecoveryRejected, 0, 9)
	expectStage(t, matter, domain.RecoveryRefused)
	expectStageSince(t, matter, 9)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 10)
	expectStage(t, matter, domain.RecoveryAwaitingAnswer)
	expectStageSince(t, matter, 10)
	answer(t, matter, domain.RecoveryPartiallyAccepted, 30000, 11)
	expectStage(t, matter, domain.RecoveryAwaitingPayment)
	expectStageSince(t, matter, 11)
	learnCollection(t, matter, 10000, 12)
	expectStage(t, matter, domain.RecoveryAwaitingPayment)
	expectStageSince(t, matter, 11)
	learnCollection(t, matter, 30000, 13)
	expectStage(t, matter, domain.RecoveryRecovered)
	expectStageSince(t, matter, 13)
	if err := matter.Close(domain.RecoveryClosure{Reason: "收齐", ClosedBy: recoveryClerk, ClosedAt: after(14)}); err != nil {
		t.Fatal(err)
	}
	expectStage(t, matter, domain.RecoveryEnded)
	expectStageSince(t, matter, 14)
}

// 全部认可取应追偿金额，部分认可要比它小；还没核定金额、还没提出过，都记不了认可。
func TestAnAcceptanceIsMeasuredAgainstTheAmountToRecover(t *testing.T) {
	matter := openMatter(t)
	refused := func(name string, response domain.RecoveryResponse, want error) {
		t.Helper()
		if err := matter.RecordResponse(response); !errors.Is(err, want) {
			t.Fatalf("%s：err = %v", name, err)
		}
	}
	refused("还没提出过", recoveryResponse(domain.RecoveryUnderReview, 0, 1), domain.ErrRecoveryNotSubmitted)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 2)
	refused("答复早于提出", recoveryResponse(domain.RecoveryUnderReview, 0, 1), domain.ErrInvalidRecoveryResponse)
	refused("金额没核定", recoveryResponse(domain.RecoveryAccepted, 0, 3), domain.ErrRecoveryAmountMissing)
	learnAmount(t, matter, 1, 50000)
	refused("部分认可填了全数", recoveryResponse(domain.RecoveryPartiallyAccepted, 50000, 3), domain.ErrRecoveryPartOfNothing)
	refused("部分认可填了零", recoveryResponse(domain.RecoveryPartiallyAccepted, 0, 3), domain.ErrRecoveryPartOfNothing)
	nameless := recoveryResponse(domain.RecoveryRejected, 0, 3)
	nameless.Reference = ""
	refused("找不到原件的答复", nameless, domain.ErrInvalidRecoveryResponse)

	answer(t, matter, domain.RecoveryAccepted, 1, 3)
	verdict, _ := matter.Verdict()
	if verdict.AcceptedMinor != 50000 || verdict.Currency != "CNY" || verdict.AmountSequence != 1 {
		t.Fatalf("全部认可 = %+v", verdict)
	}
	// 收到四万之后，对方改口只认三万：先把多收的那笔核销撤掉再改。
	learnCollection(t, matter, 40000, 4)
	refused("认可低于已收", recoveryResponse(domain.RecoveryPartiallyAccepted, 30000, 5), domain.ErrRecoveryBelowCollected)
	refused("收了钱之后拒赔", recoveryResponse(domain.RecoveryRejected, 0, 5), domain.ErrRecoveryBelowCollected)
	// 还在审不是定论，不动先前那一次认可。
	answer(t, matter, domain.RecoveryUnderReview, 0, 6)
	if kept, _ := matter.Verdict(); kept.AcceptedMinor != 50000 {
		t.Fatalf("还在审把认可冲掉了：%+v", kept)
	}
}

// 对方认可了、没付清的不能结束；结束之后什么都不再往里记。
func TestAMatterOwedMoneyStaysOpenAndAClosedOneTakesNothing(t *testing.T) {
	matter := openMatter(t)
	learnAmount(t, matter, 1, 50000)
	act(t, matter, domain.FormalAssertion, domain.RecoverySubmitted, 0, 2)
	answer(t, matter, domain.RecoveryAccepted, 0, 3)
	closure := domain.RecoveryClosure{Reason: "不追了", ClosedBy: recoveryClerk, ClosedAt: after(4)}
	if err := matter.Close(closure); !errors.Is(err, domain.ErrRecoveryStillOwed) {
		t.Fatalf("欠着钱就结束：err = %v", err)
	}
	answer(t, matter, domain.RecoveryRejected, 0, 5)
	if err := matter.Close(domain.RecoveryClosure{ClosedBy: recoveryClerk, ClosedAt: after(6)}); !errors.Is(err, domain.ErrInvalidRecovery) {
		t.Fatalf("没说为什么：err = %v", err)
	}
	if err := matter.Close(closure); err != nil {
		t.Fatal(err)
	}
	for name, err := range map[string]error{
		"期限": matter.SetDeadline(enteredDeadline(domain.FormalAssertion, 72, domain.RecoveryCountsWhenSent)),
		"提出": matter.RecordAction(recoveryAction(domain.FormalAssertion, domain.RecoverySubmitted, 0, 8)),
		"答复": matter.RecordResponse(recoveryResponse(domain.RecoveryAccepted, 0, 8)),
		"结束": matter.Close(closure),
	} {
		if !errors.Is(err, domain.ErrRecoveryClosed) {
			t.Errorf("结束之后记%s：err = %v", name, err)
		}
	}
}

// 结算告诉的两个数只往后走，不算办一步：晚到的旧消息不盖过新的，页面手里的 revision 也不因此作废。
func TestWhatSettlementSaysOnlyMovesForward(t *testing.T) {
	matter := openMatter(t)
	learnAmount(t, matter, 2, 40000)
	learnAmount(t, matter, 1, 50000)
	if amount, _ := matter.Amount(); amount.Sequence != 2 || amount.TotalMinor != 40000 {
		t.Fatalf("应追偿 = %+v", amount)
	}
	learnCollection(t, matter, 30000, 9)
	learnCollection(t, matter, 10000, 8)
	if matter.Collected().AmountMinor != 30000 {
		t.Fatalf("已收 = %+v", matter.Collected())
	}
	if matter.Revision() != 1 {
		t.Fatalf("revision = %d", matter.Revision())
	}
	if err := matter.LearnAmount(domain.RecoveryAmount{Sequence: 3, Currency: "CNY", DecidedAt: after(1)}); !errors.Is(err, domain.ErrInvalidRecovery) {
		t.Fatalf("应追偿为零：err = %v", err)
	}
}

func TestRecoveryWordsRoundTrip(t *testing.T) {
	for _, word := range []string{"PRELIMINARY_NOTICE", "FORMAL_ASSERTION"} {
		if kind, known := domain.ParseRecoveryStepKind(word); !known || kind.String() != word {
			t.Errorf("步骤 %s", word)
		}
	}
	for _, word := range []string{"SUBMITTED", "DELIVERED", "ACKNOWLEDGED", "SUBMISSION_FAILED", "DELIVERY_FAILED"} {
		if milestone, known := domain.ParseRecoveryMilestone(word); !known || milestone.String() != word {
			t.Errorf("节点 %s", word)
		}
	}
	for _, word := range []string{"MORE_INFORMATION", "UNDER_REVIEW", "ACCEPTED", "PARTIALLY_ACCEPTED", "REJECTED"} {
		if response, known := domain.ParseRecoveryAnswer(word); !known || response.String() != word {
			t.Errorf("答复 %s", word)
		}
	}
	if _, known := domain.ParseRecoveryAnswer(""); known {
		t.Error("空词被认成了一种答复")
	}
}
