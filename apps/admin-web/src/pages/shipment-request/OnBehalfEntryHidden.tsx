/**
 * 运单代录各页对明确没有那一种授予的人（ADR-0315）：页头照旧，表单换成一句谁能用。授予对照来自端点表，见 components/registration
 * 的 EntryGuard。`width` 照搬各页自己的版心，免得收起前后页头挪位。
 */
export function OnBehalfEntryHidden({ title, purpose, width, hint }: { title: string; purpose: string; width: string; hint: string }) {
  return (
    <div className="flex-1 overflow-y-auto">
      <div className={`${width} mx-auto px-6 py-6 space-y-4`}>
        <header>
          <h1 className="type-title font-bold text-idpxyz-textBright">{title}</h1>
          <p className="type-body leading-5 text-idpxyz-textMuted mt-1">{purpose}</p>
        </header>
        <p className="type-body text-idpxyz-breadcrumb">{hint}</p>
      </div>
    </div>
  );
}
