import { useMemo, type ReactNode } from 'react';
import { useRegisterList } from './register-list';
import type { ListColumn } from '../../templates';
import { listBusinessParties, listGroupLegalEntities, listReferenceConfigurations, listScopeNames, listServiceProducts } from './api';
import { useClaimTerms } from '../visibility/use-claim-terms';
import { emptyNameDirectory, nameDirectoryOf, refHash, refName, type NameDirectory, type RefKind, type RowRefs } from './ref-links';

// 引用画成链接（票 party-commercial-uiux/07）。去处与名称的规则在 ref-links.ts，这里只摆。

/**
 * 页面里各引用格共用的名称目录：业务参与方册与责任法人册各读一次，不逐行请求。读不到（未配置、无权、出错）就是空目录，
 * 引用格照样只显标识——名称是帮人认的，读不到不该让表格报错。
 */
export function useNameDirectory(): NameDirectory {
  // 两册经取数层读，与往来单位页、公司主体页的列表同一份缓存。
  const parties = useRegisterList(listBusinessParties).answer;
  const entities = useRegisterList(listGroupLegalEntities).answer;
  return useMemo(
    () =>
      parties === null && entities === null
        ? emptyNameDirectory
        : nameDirectoryOf(
            parties?.kind === 'outcome' ? parties.body : null,
            entities?.kind === 'outcome' ? entities.body : null,
          ),
    [parties, entities],
  );
}

/**
 * 商业规则与合同这些页用的目录：在往来单位与公司主体之外，再收服务产品、适用范围与随产品发布的参考配置。单立一个，只显
 * 单位名称的页不必多读三本册。
 */
export function useCommercialNameDirectory(): NameDirectory {
  const parties = useRegisterList(listBusinessParties).answer;
  const entities = useRegisterList(listGroupLegalEntities).answer;
  const products = useRegisterList(listServiceProducts).answer;
  const scopes = useRegisterList(listScopeNames).answer;
  const references = useRegisterList(listReferenceConfigurations).answer;
  const { terms: claimTerms } = useClaimTerms();
  return useMemo(
    () =>
      nameDirectoryOf(parties?.kind === 'outcome' ? parties.body : null, entities?.kind === 'outcome' ? entities.body : null, {
        products: products?.kind === 'outcome' ? products.body.products : undefined,
        scopes: scopes?.kind === 'outcome' ? scopes.body.scopes : undefined,
        references: references?.kind === 'outcome' ? references.body : undefined,
        claimTerms,
      }),
    [parties, entities, products, scopes, references, claimTerms],
  );
}

/**
 * 一格引用：有名称时名称在上、标识小字在下；没有名称只显标识（`text` 给了就显 `text`，如带版本号的「合同@v1」）。
 * 点了去对象所在的页并带上检索词。阻止冒泡：引用格所在的行可能自己就能点开详情，点链接不该同时开详情。
 */
export function RefLink({
  kind,
  id,
  text,
  directory,
  name: given,
}: {
  kind: RefKind;
  id: string;
  text?: string;
  /** 合同、规则包、策略没有名称，可不传。 */
  directory?: NameDirectory;
  /** 没有登记名称的对象，由页面给一句认得出它的话，摆在名称的位置上。 */
  name?: string;
}) {
  const name = given ?? (directory ? refName(directory, kind, id) : null);
  return (
    <a
      href={refHash(kind, id)}
      onClick={(event) => event.stopPropagation()}
      className="text-idpxyz-accent hover:underline focus-visible:underline"
    >
      {name ? (
        <>
          <span className="block font-sans type-value">{name}</span>
          <span className="block font-mono type-caption text-idpxyz-breadcrumb">{text ?? id}</span>
        </>
      ) : (
        <span className="font-mono">{text ?? id}</span>
      )}
    </a>
  );
}

/** 行模型列表里有引用的格换成链接，其余照原样；格里显示的字仍取行模型的那一份（可能带版本号）。 */
export function withRefLinks<Row extends { values: Readonly<Record<string, string>>; refs?: RowRefs }>(
  columns: ListColumn<Row>[],
  directory: NameDirectory,
): ListColumn<Row>[] {
  return columns.map((column) => ({
    ...column,
    render: (row: Row): ReactNode => {
      const ref = row.refs?.[column.id];
      return ref ? (
        <RefLink kind={ref.kind} id={ref.id} text={row.values[column.id]} directory={directory} />
      ) : (
        column.render(row)
      );
    },
  }));
}
