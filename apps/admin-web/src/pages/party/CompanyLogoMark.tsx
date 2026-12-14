import { Building2 } from 'lucide-react';
import type { ProfileLogoRecord } from './api';
import { logoDataUrl } from './company-logo';

/**
 * 一家公司的小标记：登了公司标志就显标志，没登显公司名的头一个字，连名字也没有显一枚楼的图标。列表与详情头区用同一枚，
 * 人在两处靠同一个样子认出同一家公司。
 *
 * 标志的底固定是白：标志多半按白底设计，跟着深色主题换底会把深色字的标志吃掉。`fit` 给详情头区——横向的标志按原比例
 * 放宽，不挤成一个点；列表用缺省的方块，一列名字才对得齐。
 */
export function CompanyLogoMark({
  logo,
  name,
  fit = false,
}: {
  logo?: ProfileLogoRecord;
  name?: string;
  fit?: boolean;
}) {
  const box = 'flex h-7 shrink-0 items-center justify-center overflow-hidden rounded-md border border-idpxyz-border';
  if (logo) {
    return (
      <span className={`${box} bg-white p-0.5 ${fit ? 'min-w-7 max-w-[5.5rem]' : 'w-7'}`}>
        <img src={logoDataUrl(logo)} alt="" className="max-h-full max-w-full object-contain" />
      </span>
    );
  }
  const initial = Array.from((name ?? '').trim())[0];
  return (
    <span className={`${box} w-7 bg-idpxyz-sidebar type-body font-medium text-idpxyz-breadcrumb`} aria-hidden="true">
      {initial ?? <Building2 className="h-3.5 w-3.5" />}
    </span>
  );
}
