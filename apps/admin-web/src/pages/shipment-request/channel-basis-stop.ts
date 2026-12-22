// 择优建立停在「译成依据」那一段时，服务端随 503 带回停在哪一格（parcel-shipment 翻译器具名的停下）。每一格说去哪里改：渠道择优
// 页的取数登记、账号使用授权、供应商协议、渠道产品，或委托的接受。表外的码原样示出，不归进某一格——那会让一种新停因冒充另一种。

export const channelBasisStopTexts: Record<string, string> = {
  SELECTED_RATE_ABSENT: '择优选中的候选没带出价的价卡，这是系统装配缺件，请联系系统管理员。',
  ACCOUNT_USE_NOT_CONFIGURED: '这个候选在渠道择优取数里没登账号使用授权：到渠道择优页「登记取数」补登。',
  ACCOUNT_USE_NOT_REGISTERED: '取数登记指名的账号使用授权在册上没有：核对授权编号，或先登记这条授权。',
  ACCOUNT_USE_CHANNEL_MISMATCH: '取数登记指名的账号使用授权盖的是另一个渠道产品：改登这个渠道自己的授权。',
  ACCOUNT_USE_GRANTEE_MISMATCH: '账号使用授权授给的不是这一票的签约法人：请账号持有人给这个法人发授权。',
  ACCOUNT_USE_SCOPE_MISMATCH: '账号使用授权盖的是另一个商业范围：改登盖这个范围的授权。',
  ACCOUNT_USE_REVOKED: '账号使用授权已被持有人撤销：取得新授权后改登取数。',
  ACCOUNT_USE_NOT_EFFECTIVE: '账号使用授权此刻不在有效期（未起效或已到期）：续期，或改登取数。',
  AGREEMENT_NOT_CONFIGURED: '这个候选在渠道择优取数里没登供应商协议，或锁定的那一版协议在册上没有：到渠道择优页「登记取数」补登或改正。',
  AGREEMENT_NOT_REGISTERED: '取数指着的那一版供应商协议没有正文：到供应商与采购核对这一版。',
  AGREEMENT_TERMINATED: '取数锁定的那一版供应商协议已终止：给协议发新版本，取数把协议版本留空改成随协议换版，或锁新的那一版。',
  AGREEMENT_NOT_EFFECTIVE:
    '取数锁定的那一版供应商协议此刻不在用（未生效，或已截止、已收尾）：到渠道择优页「登记取数」把协议版本留空改成随协议换版，或锁在用的那一版。',
  AGREEMENT_NO_VERSION_IN_FORCE: '取数随协议换版，但这份供应商协议此刻一版在用的都没有：给协议发一版，或改登别的协议。',
  AGREEMENT_VERSIONS_OVERLAP: '取数随协议换版，但这份供应商协议此刻有两版同时在用：到供应商与采购打开这份协议，收尾其中一版。',
  AGREEMENT_LEGAL_ENTITY_MISMATCH: '供应商协议是另一个法人签的，不是这一票的签约法人：改登这个法人签的协议。',
  AGREEMENT_PLAN_NOT_AGREED: '候选出价用的采购价卡不是那一版供应商协议约定的：在协议里约定这张卡，或改登取数的价卡。',
  CHANNEL_PRODUCT_NOT_REGISTERED: '候选的渠道产品不在渠道产品册上：先登记渠道产品。',
  CHANNEL_PRODUCT_NOT_OFFERED: '候选的渠道产品此刻不在供（未开始或已停用）。',
  CHANNEL_PRODUCT_PROVIDER_MISMATCH: '供应商协议的供应商不是这个渠道产品的服务方：改登这家服务方的协议，或改渠道产品登记。',
  ACCEPTANCE_RESOLUTION_NOT_CONFIGURED: '委托接受时的商业解析没有接上，这是系统装配缺件，请联系系统管理员。',
  ACCEPTANCE_RESOLUTION_NOT_FORMED: '这件包裹所属的委托还没有接受，或读不到接受时的商业解析：先办完接受。',
  RESPONSIBLE_LEGAL_ENTITY_UNRESOLVED: '读不出这一票的签约法人（接受时的商业解析不唯一，或法人不在册）：到参与方页核对法人。',
};

/** CHANNEL_BASIS_TRANSLATION_STOPPED 的一句话。没有停因码即服务端没具名（依据此刻读不回之类），照旧说笼统的那一句。 */
export function channelBasisStopText(reason?: string): string {
  const lead = '择优选出了渠道，但没能译成建立面单交易的依据，没有建立交易';
  if (reason === undefined) return `${lead}：账号使用授权或供应商协议还没登记或对不上，或依据此刻读不回。`;
  const text = channelBasisStopTexts[reason];
  return text === undefined ? `${lead}（停在 ${reason}）。` : `${lead}。${text}`;
}
