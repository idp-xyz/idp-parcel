import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import type { CommercialObjectKindName } from './publication-draft-api';

/**
 * 商业版本按身份读回一条（ADR-0361；票 commercial-version-object-pages/01）：身份是（类别、对象、版本），范围不是键。
 * `version` 与该类别目录行同形——读口是目录的投影，不另立第二套转写；页面把它当作目录里的一行用。
 * 不在册与别的租户同形，答 `COMMERCIAL_VERSION_NOT_FOUND`。
 */
export type CommercialVersionReadBody<Record> =
  | { outcome: 'COMMERCIAL_VERSION_READ'; kind: CommercialObjectKindName; version: Record }
  | { outcome: 'COMMERCIAL_VERSION_NOT_FOUND' };

/** 页面状态区里给操作者看的端点说明；路径本身写在下面的模板串里，与 parcel-api 端点表那一行同形。 */
export const commercialVersionReadbackEndpointNote = 'GET /commercial-version-readbacks/{kind}/{objectId}/{version}';

export function readCommercialVersion<Record>(
  kind: CommercialObjectKindName,
  objectId: string,
  version: string,
): Promise<ApiResult<CommercialVersionReadBody<Record>>> {
  return exchangeMasterData<CommercialVersionReadBody<Record>>(
    `/commercial-version-readbacks/${encodeURIComponent(kind)}/${encodeURIComponent(objectId)}/${encodeURIComponent(version)}`,
  );
}

/** 读回答复里的那一版；没读到（未答、未形成、不在册）是 null。 */
export function readVersionOf<Record>(answer: ApiResult<CommercialVersionReadBody<Record>> | null): Record | null {
  return answer?.kind === 'outcome' && answer.body.outcome === 'COMMERCIAL_VERSION_READ' ? answer.body.version : null;
}

/**
 * 「这个对象下一版叫什么」的答复。版本号由系统排、不由人起：发布表单不摆版本号一格，照 `nextVersion` 送。排法只在服务端
 * 一处，表单不自己数——目录是分页读的，只看一页会把已有的号再排一次。还没有任何一版的对象答它的第一版。
 */
export interface CommercialVersionNumberingBody {
  outcome: 'COMMERCIAL_VERSION_NUMBERING_READ';
  kind: CommercialObjectKindName;
  objectId: string;
  nextVersion: string;
  /** 下一版上已有一份待批准的录入：照这个号再存一次是替换它。 */
  replacesPendingDraft: boolean;
  /** 已占住的号：已发布的各版，加上已批准、内容已固定的。 */
  takenVersions: string[];
}

export function readCommercialVersionNumbering(
  kind: CommercialObjectKindName,
  objectId: string,
): Promise<ApiResult<CommercialVersionNumberingBody>> {
  return exchangeMasterData<CommercialVersionNumberingBody>(
    `/commercial-version-numbering/${encodeURIComponent(kind)}/${encodeURIComponent(objectId)}`,
  );
}
