import { FieldLabel } from '../../components/FieldHelp';
import { formatInstant } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { CopyCode } from '../reference-data/ReferenceStatus';
import { link } from './ChangeFields';
import { NumberingDetail, NumberPreview, RuleFacts } from './NumberingWorkbench';
import { TemplateParts } from './TemplateParts';
import { versionLabel } from './TimeZoneDialog';
import { registrantWords } from './rows';
import { masterNames, masterTemplate, type MasterFormat, type MasterRule } from './master-codes';

type EditRule = (initial: MasterFormat) => void;
const mode = (format: MasterFormat) => format.allowManual ? '自动或手填' : '仅自动';

function MasterUsage({ rule }: { rule: MasterRule }) {
  return (
    <section className="space-y-3">
      <RuleFacts>
        <dt>已登记</dt>
        <dd>{rule.count.toLocaleString('zh-CN')}</dd>
        <dt><FieldLabel label="已取未登" help="已占用但尚未正式登记的编码，包括待审批的服务产品。" /></dt>
        <dd>{rule.pending.toLocaleString('zh-CN')}</dd>
        <dt>当前前缀最高流水</dt>
        <dd>{rule.high || '—'}</dd>
        <dt>最近取号</dt>
        <dd className="break-all">{rule.last ? <CopyCode label="最近取号" code={rule.last} /> : '暂无取号记录'}</dd>
        <dt>下一编码预览</dt>
        <dd className="break-all">{rule.next ? <CopyCode label="下一编码" code={rule.next} /> : '流水已用完'}</dd>
      </RuleFacts>
      <p className="text-idpxyz-breadcrumb">已取出的编码永久保留。手填和历史编码也会影响下一流水号。</p>
    </section>
  );
}

function MasterHistory({ rule, edit }: { rule: MasterRule; edit?: EditRule }) {
  const names = useOperatorNames();
  if (!rule.history.length) {
    return (
      <section className="space-y-2 border-b border-idpxyz-border pb-3">
        <strong>{versionLabel.IN_FORCE} · 产品默认</strong>
        <div><TemplateParts template={masterTemplate(rule)} /></div>
        <p>起始流水 {rule.start} · {mode(rule)}</p>
        <p className="text-idpxyz-breadcrumb">暂无变更记录。</p>
      </section>
    );
  }
  return rule.history.map(v => {
    const current = v.revision === rule.revision;
    return (
      <section key={v.revision} className="space-y-2 break-words border-b border-idpxyz-border pb-3">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <strong>{current ? versionLabel.IN_FORCE : versionLabel.SUPERSEDED} · {formatInstant(v.at)}</strong>
          <span className="text-idpxyz-breadcrumb">第 {v.revision} 版</span>
        </div>
        <TemplateParts template={masterTemplate(v)} />
        <p>起始流水 {v.start} · {rule.space === rule.kind ? mode(v) : '手填设置沿用往来单位'}</p>
        <p>{v.reason || '未记录变更原因'}</p>
        <p className="text-idpxyz-breadcrumb">{registrantWords(v.by, names)} · 登记于 {formatInstant(v.at)}</p>
        {edit && !current && <button type="button" className={link} onClick={() => edit(v)}>复制为新规则</button>}
      </section>
    );
  });
}

export function MasterRuleDetailPanel({ rule, close, edit }: { rule: MasterRule; close: () => void; edit?: EditRule }) {
  const current = rule.history.find(v => v.revision === rule.revision);
  const template = masterTemplate(rule);
  return (
    <NumberingDetail
      title={masterNames[rule.kind]}
      subtitle={`主数据编码 · ${rule.revision ? '本公司规则' : '产品默认'}`}
      edit={edit && (() => edit(rule))}
      close={close}
    >
      {(tab, select) => {
        if (tab === '流水使用情况') return <MasterUsage rule={rule} />;
        if (tab === '变更历史') return <MasterHistory rule={rule} edit={edit} />;
        return (
          <>
            <NumberPreview
              title="下一编码预览"
              code={rule.next}
              copyLabel="下一编码"
              empty="流水已用完，请更换前缀。"
              template={template}
              note="预览不占号，实际编码以取号结果为准。"
            />
            <RuleFacts>
              <dt>重置周期</dt><dd>不重置</dd>
              <dt>起始流水号</dt><dd>{rule.start}</dd>
              <dt>流水位数</dt><dd>至少 {rule.width} 位</dd>
              <dt>编码前缀</dt><dd className="font-mono">{rule.prefix}</dd>
              <dt>编码方式</dt><dd>{mode(rule)}</dd>
              <dt>生效时间</dt><dd>{current ? formatInstant(current.at) : rule.revision ? '暂无记录' : '产品默认'}</dd>
            </RuleFacts>
            {rule.space === 'BUSINESS_PARTY' && (
              <p className="text-idpxyz-breadcrumb">客户、供应商与普通往来单位共用查重范围。手填权限由「往来单位」规则统一管理。</p>
            )}
            <button type="button" className={link} onClick={() => select('流水使用情况')}>查看流水使用情况</button>
            <details>
              <summary className={link}>技术详情</summary>
              <p className="mt-2 break-all font-mono">{rule.kind} · {template}</p>
            </details>
          </>
        );
      }}
    </NumberingDetail>
  );
}
