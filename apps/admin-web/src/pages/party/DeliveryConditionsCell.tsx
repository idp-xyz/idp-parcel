import type { DeliveryConditionRecord } from './api';
import { RefLink } from './RefLink';
import type { ReferenceTitles } from './reference-titles';
import { useReferenceTitles } from './use-reference-titles';

/** 一个引用格的值：随产品发布的候选显标题（引用串进悬停），租户自己写的照原样显示。 */
function ReferenceName({ value, titles }: { value: string; titles: ReferenceTitles }) {
  const title = titles.get(value);
  return title === undefined ? (
    <span className="break-all text-idpxyz-text">{value}</span>
  ) : (
    <span className="text-idpxyz-text" title={value}>
      {title}
    </span>
  );
}

/**
 * 目录行上那一节交付条件的显法（票 admin-write-faces/25 裁读回折进两张既有目录行）：服务产品行显产品层，客户合同行显合同层
 * 连同所收紧的产品版本。没声明显「没有写」——那是这一版如实的状态，不显默认、不拿空数组冒充「没有方式」；页面先看键在不在
 * （与 contentRegistered 那条纪律同）。合同行只显自己这半（所收紧的是哪一版），不去产品行对照——这是选的不是漏的：两层一处
 * 对照归日后政策页一册的票。
 */
export function DeliveryConditionsCell({
  conditions,
  absentNote,
}: {
  conditions?: DeliveryConditionRecord;
  /** 键缺席时跟在「没有写」后面的那一句后果。不给就不写，合同层与产品层的空不是同一句话。 */
  absentNote?: string;
}) {
  const titles = useReferenceTitles();
  if (!conditions) {
    return (
      <div>
        <p className="text-idpxyz-textMuted">没有写</p>
        {absentNote ? <p className="mt-0.5 type-caption text-idpxyz-textMuted">{absentNote}</p> : null}
      </div>
    );
  }
  return (
    <div className="type-body leading-4 space-y-0.5">
      {conditions.tightens ? (
        <p className="text-idpxyz-textMuted">
          比产品 <RefLink kind="service-product" id={conditions.tightens.objectId} />
          <span className="font-mono text-idpxyz-text"> @ {conditions.tightens.version}</span> 更严
        </p>
      ) : null}
      <p className="text-idpxyz-textMuted">
        交付方式：
        {conditions.methods.length === 0
          ? '（数据异常：一种交付方式都没有）'
          : conditions.methods.map((method, index) => (
              <span key={method}>
                {index > 0 ? '、' : null}
                <ReferenceName value={method} titles={titles} />
              </span>
            ))}
      </p>
      <p className="text-idpxyz-textMuted">
        谁可以收件：
        <ReferenceName value={conditions.recipientScopeRule} titles={titles} />
      </p>
      <p className="text-idpxyz-textMuted">
        交付证明：
        <ReferenceName value={conditions.proofOfDeliveryRule} titles={titles} />
      </p>
    </div>
  );
}
