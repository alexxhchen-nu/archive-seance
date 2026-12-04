import { createRoot, type Root } from 'react-dom/client';
import { DotMatrix } from '@/components/ui/dot-matrix/dot-matrix';
import type { DotMatrixPatternName } from '@/components/ui/dot-matrix/dot-matrix-patterns';

export interface DotMatrixPatch {
  pattern?: DotMatrixPatternName;
  /** 0..1 fill for determinate patterns such as `progress`. */
  value?: number;
  paused?: boolean;
  label?: string;
}

export interface DotMatrixIndicatorHandle {
  /** Shows the indicator with `patch` over the indeterminate orbit default (no carry-over from earlier calls). */
  show(patch?: DotMatrixPatch): void;
  hide(): void;
  unmount(): void;
}

const INDETERMINATE: DotMatrixPatch = { pattern: 'orbit', label: 'Loading' };

export function mountDotMatrixIndicator(container: HTMLElement): DotMatrixIndicatorHandle {
  let root: Root | null = null;
  let props: DotMatrixPatch = INDETERMINATE;

  const renderFallback = (): void => {
    container.innerHTML = '<output></output>';
    const out = container.firstElementChild!;
    out.setAttribute('aria-label', props.label ?? 'Loading');
    out.setAttribute('data-pattern', props.pattern ?? 'orbit');
    if (props.value !== undefined) out.setAttribute('data-value', String(props.value));
  };

  return {
    show(patch: DotMatrixPatch = {}): void {
      props = { ...INDETERMINATE, ...patch };
      container.hidden = false;
      if (typeof IntersectionObserver === 'undefined') {
        renderFallback();
        return;
      }
      root ??= createRoot(container);
      root.render(
        <DotMatrix
          pattern={props.pattern ?? 'orbit'}
          lattice="circle"
          size={20}
          color="var(--accent)"
          aria-label={props.label ?? 'Loading'}
          {...(props.value !== undefined ? { value: props.value } : {})}
          state={props.paused ? 'paused' : 'running'}
        />
      );
    },
    hide(): void {
      if (root) {
        root.render(null);
      } else {
        container.replaceChildren();
      }
      container.hidden = true;
    },
    unmount(): void {
      root?.unmount();
      root = null;
      container.replaceChildren();
      container.hidden = true;
    }
  };
}
