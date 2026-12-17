import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { recoveryKeywordHash } from './claims-address';
import { RecoveryOpeningDialog, type RecoverySeed } from './RecoveryOpeningDialog';

// 从一项客户索赔、一件异常案件里发起追偿：带着那边已经知道的包裹与损失类型开立项窗口，立上了就去「追偿」签接着办。两处共用这一件。

export function RecoveryEntry({ seed, note }: { seed: RecoverySeed; note: string }) {
  const [opening, setOpening] = useState(false);
  return (
    <div className="space-y-2">
      <p>{note}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setOpening(true)}>
          立项追偿…
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            window.location.hash = recoveryKeywordHash(seed.parcel);
          }}
        >
          看这件包裹的追偿
        </Button>
      </div>
      <RecoveryOpeningDialog
        open={opening}
        seed={seed}
        onOpenChange={setOpening}
        onOpened={(_, parcel) => {
          window.location.hash = recoveryKeywordHash(parcel);
        }}
      />
    </div>
  );
}
