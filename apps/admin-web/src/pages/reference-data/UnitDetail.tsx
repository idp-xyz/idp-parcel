import { useTabScroll } from '../../templates/workspace-view-state';
import { Button } from '@idpxyz/ui-primitives';
import { X } from 'lucide-react';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { estimateLengthUnits, estimateWeightUnits } from '../pricing/estimate-units';
import type { UnitRecord } from './api';
import { CopyCode } from './ReferenceStatus';
import { UnitConverter, type ConversionDraft } from './UnitConverter';
import { unitCategoryLabel, unitConversionText } from './rows';
import { unitFamily } from './unit-options';

function EstimateScope({ unit, leave }: { unit: UnitRecord; leave: () => void }) {
  const weights = unit.category === 'WEIGHT';
  const dimensions = unit.category === 'LENGTH';
  const choices = weights ? estimateWeightUnits : estimateLengthUnits;
  const supported = choices.includes(unit.code);
  return (
    <section className="space-y-1.5 border-t border-idpxyz-border pt-3">
      <h3 className="font-semibold text-idpxyz-textBright">业务适用范围</h3>
      {weights || dimensions ? (
        <>
          <p>
            计价试算的{weights ? '实重' : '尺寸'}
            {supported ? '可直接选用' : '暂不支持'} {unit.code}。
          </p>
          <p className="text-idpxyz-breadcrumb">可选单位　{choices.join('、')}</p>
          <p>计价时，实重和尺寸按价卡要求换算。进位按价卡执行。</p>
        </>
      ) : unit.category === 'VOLUME' ? (
        <p>体积重由计价模块按包裹长、宽、高和价卡体积系数计算。计费重量的取值和进位按价卡执行。</p>
      ) : (
        <p>件数换算用于核对数量。计价试算需要填写包裹实重，件数不能代替实重。</p>
      )}
      <a
        className="inline-block text-idpxyz-accent hover:underline"
        href="#/pricing-estimate"
        onClick={(e) => {
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) leave();
        }}
      >
        前往计价试算 ↗
      </a>
    </section>
  );
}

export function UnitDetail({
  unit,
  rows,
  draft,
  onChange,
  close,
}: {
  unit: UnitRecord;
  rows: UnitRecord[];
  draft: ConversionDraft;
  onChange: (next: ConversionDraft) => void;
  close: () => void;
}) {
  const aliases = rows.filter((row) => row.code !== unit.code && unitFamily(row.code) === unitFamily(unit.code));
  const scroll = useTabScroll(`unit.${unit.code}`, true);
  return (
    <div
      className="flex h-full min-w-0 flex-col bg-idpxyz-bg type-body text-idpxyz-text"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
          event.preventDefault();
          close();
        }
      }}
    >
      <header className="flex items-start justify-between gap-2 border-b border-idpxyz-border px-5 py-3">
        <div className="min-w-0">
          <h2 className="type-title font-semibold text-idpxyz-textBright">
            {unit.nameZh} <span className="font-mono">{unit.code}</span>
          </h2>
          <p className="text-idpxyz-breadcrumb">
            {unit.nameEn} · {unitCategoryLabel(unit.category)}
          </p>
        </div>
        <Button size="icon" variant="ghost" aria-label="关闭详情" title="关闭（Esc）" onClick={close}>
          <X size={16} />
        </Button>
      </header>
      <div {...scroll} className="min-h-0 flex-1 space-y-4 overflow-auto px-5 py-4">
        <div className="space-y-1">
          <p className="font-medium tabular-nums text-idpxyz-textBright">
            {unit.code === unit.baseUnit ? unitCategoryLabel(unit.category) : ''}
            {unitConversionText(unit, rows)}
          </p>
          {!!aliases.length && <p className="text-idpxyz-breadcrumb">同一单位的其他写法　{aliases.map((r) => r.code).join('、')}</p>}
        </div>
        <UnitConverter source={unit} rows={rows} draft={draft} onChange={onChange} />
        <section className="space-y-2 border-t border-idpxyz-border pt-3">
          <h3 className="font-semibold text-idpxyz-textBright">单位信息</h3>
          <dl className="flex flex-wrap gap-x-6 gap-y-2">
            {(
              [
                ['系统代码', unit.code],
                ['单位符号', unit.symbol],
                ['国际代码', unit.commonCode],
              ] as const
            ).map(([label, code]) => (
              <div key={label}>
                <dt className="mb-1 text-idpxyz-breadcrumb">{label}</dt>
                <dd>
                  <CopyCode code={code} label={label} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
        <EstimateScope unit={unit} leave={close} />
        <details className="space-y-1 text-idpxyz-breadcrumb">
          <summary className="cursor-pointer text-idpxyz-accent">使用说明</summary>
          <p>系统代码用于系统内识别，单位符号用于日常展示，国际代码采用联合国第 20 号建议书的写法，供对外交换时核对。</p>
          <p>同一类别内才能换算。交换单位时保留输入的数值。等号表示精确值，约等号表示按六位有效数字四舍五入。结果仅供核对。</p>
        </details>
        <TechnicalDetails
          rows={[
            { label: '类别码', value: unit.category },
            { label: '基准单位', value: unit.baseUnit },
            { label: '对基准单位的系数', value: unit.factorToBase },
          ]}
        />
      </div>
    </div>
  );
}
