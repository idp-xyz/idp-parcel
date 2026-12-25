// 账套设置与记账凭证都按公司主体摆：此刻看哪一家放在地址上，从凭证的缺口去补账套、补完再回来，看的还是同一家。

import { hashWithQueryValue } from '../../templates/address-query';

export const LEDGER_ENTITY_PARAM = 'entity';

export const ledgerBooksHash = (entity: string): string => hashWithQueryValue('#/ledger-books', LEDGER_ENTITY_PARAM, entity);
