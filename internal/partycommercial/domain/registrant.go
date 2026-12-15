package domain

// registrantMark 是往来单位各册一笔修订上的登记人：操作者渠道认证出的那一位，只以引用出现。
//
// 它不是修订内容：不进快照、不进内容摘要，同一份内容换一位操作者重放仍是重放，册上留头一次落册的那一位。
// 所以它只在写的方向上走——登记用例在落册前按命令标上；从册上读回的修订不带它，由它推出的下一笔（停用、结束）
// 因此不会把上一笔的登记人当成自己的。要看每一笔是谁登的，走读口的行，不走这里。
//
// 零值是「没有操作者」：受控命令登记的批没有操作者渠道的身份，落库留空，读成未记录。
type registrantMark struct {
	registrant OperatorSubjectReference
}

// Registrant 交回登记人；第二格为假表示这一笔没有操作者。
func (mark registrantMark) Registrant() (OperatorSubjectReference, bool) {
	return mark.registrant, mark.registrant.valid()
}

// RegisteredBy 标上登记这一笔的操作者；给零值就是清掉。
func (registration BusinessPartyRegistration) RegisteredBy(registrant OperatorSubjectReference) BusinessPartyRegistration {
	registration.registrant = registrant
	return registration
}

// RegisteredBy 标上登记这一笔的操作者；给零值就是清掉。
func (registration LegalEntityRegistration) RegisteredBy(registrant OperatorSubjectReference) LegalEntityRegistration {
	registration.registrant = registrant
	return registration
}

// RegisteredBy 标上登记这一笔的操作者；给零值就是清掉。
func (registration CustomerAccountRegistration) RegisteredBy(registrant OperatorSubjectReference) CustomerAccountRegistration {
	registration.registrant = registrant
	return registration
}

// RegisteredBy 标上登记这一笔的操作者；给零值就是清掉。
func (registration PartyRelationshipRegistration) RegisteredBy(registrant OperatorSubjectReference) PartyRelationshipRegistration {
	registration.registrant = registrant
	return registration
}

// RegisteredBy 标上登记这一版的操作者；给零值就是清掉。
func (revision LegalEntityProfileRevision) RegisteredBy(registrant OperatorSubjectReference) LegalEntityProfileRevision {
	revision.registrant = registrant
	return revision
}

// RegisteredBy 标上登记这一版的操作者；给零值就是清掉。
func (revision BusinessPartyProfileRevision) RegisteredBy(registrant OperatorSubjectReference) BusinessPartyProfileRevision {
	revision.registrant = registrant
	return revision
}
