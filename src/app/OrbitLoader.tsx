import { createRoot } from 'react-dom/client';
import { DotMatrix } from '@/components/ui/dot-matrix/dot-matrix';

export interface OrbitLoaderHandle {
  show(): void;
  hide(): void;
  unmount(): void;
}

export function mountOrbitLoader(container: HTMLElement): OrbitLoaderHandle {
  let root: ReturnType<typeof createRoot> | null = null;

  return {
    show(): void {
      if (typeof IntersectionObserver === 'undefined') {
        container.hidden = false;
        container.innerHTML = '<output aria-label="Loading" data-pattern="orbit"></output>';
        return;
      }
      container.hidden = false;
      root ??= createRoot(container);
      root.render(
        <DotMatrix
          pattern="orbit"
          lattice="circle"
          size={20}
          color="var(--accent)"
          aria-label="Loading"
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
