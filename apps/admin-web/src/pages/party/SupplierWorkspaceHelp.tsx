import { FileText } from 'lucide-react';
import { Key } from './SupplyMenu';

export type SupplyView = 'tree' | 'coverage' | 'time';

const drags: Record<SupplyView, string[]> = {
  tree: ['供应商放到另一家签约主体：还没合作的建立合作，已经合作的起草协议', '协议放到另一家签约主体：照它的条款起草一份', '签约主体放到另一家签约主体：建立内部合作', '层级标签左右拖：换分组次序'],
  coverage: ['供应商放进一格：已经合作的起草这项服务的协议，还没合作的先建立合作', '协议放到同一行的另一家主体：照它的条款起草一份', '拖起供应商时，它登记过的服务那几行会亮出来'],
  time: ['条的右端向右拖：续签到停下的那天，会停在月末，或正好续满一年、两年的那天', '新版接着原来的截止日；原协议已经到期的，从今天起', '还在审批、已有新版或长期有效的协议，右端拖不动'],
};

/** 快捷键与拖动说明。只说眼前这个视图的，别的视图里的键在这里按不出来。 */
export function SupplierWorkspaceHelp({ view, mayWrite }: { view: SupplyView; mayWrite: boolean }) {
  const table = (title: string, lines: [string, string][]) => (
    <section>
      <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">{title}</h3>
      <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
        {lines.map(([what, key]) => (
          <div key={what} className="flex items-center justify-between gap-3 border-b border-idpxyz-border py-1.5 type-body">
            <dt className="text-idpxyz-text">{what}</dt>
            <dd>
              <Key>{key}</Key>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
  const common: [string, string][] = [
    ['切换层级、服务覆盖、有效期', '1 2 3'],
    ['筛选', '/'],
    [mayWrite ? '关闭右栏，取消拖动' : '关闭右栏', 'Esc'],
  ];
  const keys: Record<SupplyView, [string, [string, string][]]> = {
    tree: [
      '在层级里',
      [
        ['上下移动', '↑ ↓'],
        ['展开、收起', '→ ←'],
        ['打开详情', 'Enter'],
        ['全部展开', 'Shift + →'],
        ['全部收起', 'Shift + ←'],
        ...(mayWrite ? ([['勾选协议', '空格']] as [string, string][]) : []),
        ...common,
      ],
    ],
    coverage: ['在服务覆盖里', [['在格子间移动', '↑ ↓ ← →'], ['查看协议和可承接的供应商', 'Enter'], ['在供应商名单和格子间切换', 'Tab'], ...common]],
    time: ['在有效期里', [['上下移动', '↑ ↓'], ['看同一份协议的前后各版', '← →'], ['打开详情', 'Enter'], ...common]],
  };
  return (
    <div className="space-y-5">
      <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
        <FileText aria-hidden className="h-4 w-4 text-idpxyz-accent" />
        {mayWrite ? '快捷键和拖动' : '快捷键'}
      </h2>
      {table(...keys[view])}
      {mayWrite
        ? table(view === 'coverage' ? '对光标所在的一格' : '对光标所在的一行', [
            ['续签协议', 'R'],
            ['起草协议', 'N'],
            ['建立合作', 'C'],
            ['更多操作', '右键'],
          ])
        : null}
      {mayWrite ? (
        <section>
          <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">拖动</h3>
          <ul className="space-y-1.5 type-body text-idpxyz-text">
            {drags[view].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="mt-2 type-body text-idpxyz-breadcrumb">松手只打开填好{view === 'time' ? '起止日期的续签' : '双方的'}表单，提交前不会改动任何资料。</p>
        </section>
      ) : null}
    </div>
  );
}
