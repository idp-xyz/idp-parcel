package main

func init() {
	registerUnwired(customsAdmissionWiring{
		nodeCustomsZoneRegistration: unwiredNodeCustomsZoneRegistration{}, rejudgement: unwiredActionAdmissionRejudgement{},
		closure: unwiredActionAdmissionClosure{},
	})
}
