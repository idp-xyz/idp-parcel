// 选中了一家、却拼不出建立面单要的那几样依据时，服务端随 503 带回停在哪一格（parcel-shipment 翻译器具名的停下）。每一格说去哪里改：
// 本页的「渠道怎么选」、账号授权、供应商协议、渠道产品，或运单的受理。表外的码原样示出，不归进某一格——那会让一种新停因冒充另一种。

export const channelBasisStopTexts: Record<string, string> = {
  SELECTED_RATE_ABSENT: '选中的那一家没带出是按哪张价卡算的，这是系统装配缺件，请联系系统管理员。',
  ACCOUNT_USE_NOT_CONFIGURED: '「渠道怎么选」里没给它指定用哪个账号：到那里补上。',
  ACCOUNT_USE_NOT_REGISTERED: '「渠道怎么选」里指定的账号授权在册上没有：到那里改选，或先到「产品与渠道」登这笔授权。',
  ACCOUNT_USE_CHANNEL_MISMATCH: '「渠道怎么选」里指定的账号授权是别的渠道的：到那里改选这个渠道自己的。',
  ACCOUNT_USE_GRANTEE_MISMATCH: '账号授权没给这一票的签约公司：请账号持有人给这家公司发授权。',
  ACCOUNT_USE_SCOPE_MISMATCH: '账号授权管的是另一个业务范围：到「渠道怎么选」改选管这个范围的。',
  ACCOUNT_USE_REVOKED: '账号授权被持有人撤销了：拿到新授权以后，到「渠道怎么选」改选。',
  ACCOUNT_USE_NOT_EFFECTIVE: '账号授权不在有效期里（没开始或已到期）：到「产品与渠道」续期，或到「渠道怎么选」改选。',
  AGREEMENT_NOT_CONFIGURED: '「渠道怎么选」里没给它指定供应商协议，或锁定的那一版在册上没有：到那里补上或改选。',
  AGREEMENT_NOT_REGISTERED: '指定的那一版供应商协议没有正文：到「供应商与采购」核对这一版。',
  AGREEMENT_TERMINATED: '锁定的那一版供应商协议已经终止：给协议发新版本，再到「渠道怎么选」改成随协议换版，或锁新的那一版。',
  AGREEMENT_NOT_EFFECTIVE: '锁定的那一版供应商协议不在用（没生效、到期或收尾了）：到「渠道怎么选」改成随协议换版，或锁在用的那一版。',
  AGREEMENT_NO_VERSION_IN_FORCE: '这份供应商协议没有在用的一版：给协议发一版，或到「渠道怎么选」改选别的协议。',
  AGREEMENT_VERSIONS_OVERLAP: '这份供应商协议有两版同时在用：到「供应商与采购」打开它，收尾其中一版。',
  AGREEMENT_LEGAL_ENTITY_MISMATCH: '供应商协议不是这一票的签约公司签的：到「渠道怎么选」改选这家公司签的协议。',
  AGREEMENT_PLAN_NOT_AGREED: '比价用的采购价卡不是那份协议约定的：在协议里约定这张卡，或到「渠道怎么选」改选价卡。',
  CHANNEL_PRODUCT_NOT_REGISTERED: '渠道产品册上没有这个渠道：先到「产品与渠道」登记。',
  CHANNEL_PRODUCT_NOT_OFFERED: '这个渠道停用了，或还没到开始时间。',
  CHANNEL_PRODUCT_PROVIDER_MISMATCH: '供应商协议不是这个渠道的服务方签的：到「渠道怎么选」改选这家服务方的协议，或到「产品与渠道」改服务方。',
  ACCEPTANCE_RESOLUTION_NOT_CONFIGURED: '受理运单时找依据的那一步没有接上，这是系统装配缺件，请联系系统管理员。',
  ACCEPTANCE_RESOLUTION_NOT_FORMED: '这一票还没受理，或读不到受理时找到的依据：先办完受理。',
  RESPONSIBLE_LEGAL_ENTITY_UNRESOLVED: '读不出这一票的签约公司：到「公司主体」和「客户与合同」核对。',
};

/** CHANNEL_BASIS_TRANSLATION_STOPPED 的一句话。没有停因码即服务端没具名（依据此刻读不回之类），照旧说笼统的那一句。 */
export function channelBasisStopText(reason?: string): string {
  const lead = '选出了渠道，面单没建成';
  if (reason === undefined) return `${lead}：账号授权或供应商协议还没登或对不上，或这会儿读不到。`;
  const text = channelBasisStopTexts[reason];
  return text === undefined ? `${lead}（停在 ${reason}）。` : `${lead}：${text}`;
}
