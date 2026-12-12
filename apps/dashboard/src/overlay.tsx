import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

/**
 * Overlay layers live in one place so the stacking order is a single decision, not a
 * per-component guess. Higher wins.
 */
export const Z = {
  drawer: 40,
  scrim: 60,
  modal: 70,
  popover: 80,
  toast: 90,
} as const;

const VIEWPORT_GUTTER = 8;
const ANCHOR_GAP = 6;

/**
 * Everything that floats — dialogs, menus, popovers — renders at the end of <body>.
 * A fixed layer nested inside a card that has a transform, a filter or its own scroll
 * box is positioned against that box, which is how a backdrop ends up covering one
 * panel instead of the viewport.
 */
export function Portal({ children }: { children: ReactNode }) {
  // Resolve the host during render, not in an effect: an effect would mount the layer
  // one commit late, and the placement layout effect would measure an empty ref.
  const [host] = useState<HTMLElement | null>(() => (typeof document === "undefined" ? null : document.body));
  if (!host) return null;
  return createPortal(children, host);
}

function focusable(container: HTMLElement): HTMLElement[] {
  const selector = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled]):not([type='hidden'])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (node) => node.offsetParent !== null || node === document.activeElement,
  );
}

/** Escape closes, Tab cycles, and focus returns to whatever opened the layer. */
function useDialogBehaviour(open: boolean, onClose: () => void, ref: RefObject<HTMLElement | null>) {
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Focus the dialog itself, not its first control: opening a dialog should not
    // paint a focus ring on the close button before the user has touched anything.
    const timer = window.setTimeout(() => ref.current?.focus({ preventScroll: true }), 0);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      opener.current?.focus({ preventScroll: true });
    };
  }, [open, ref]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const node = ref.current;
      if (!node) return;
      const items = focusable(node);
      if (items.length === 0) {
        event.preventDefault();
        node.focus({ preventScroll: true });
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === node)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, ref]);
}

function useDismiss(open: boolean, onClose: () => void, ref: RefObject<HTMLElement | null>, anchor?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (ref.current?.contains(target)) return;
      if (anchor?.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, onClose, ref, anchor]);
}

export interface LayerPlacement {
  side: "top" | "bottom";
  align: "start" | "end" | "center";
}

interface LayerOptions {
  align?: "start" | "end" | "center";
  /** Match the trigger width, e.g. a select-style menu. */
  matchWidth?: boolean;
  minWidth?: number;
  maxWidth?: number;
  /** Preferred side; flips when there is no room. */
  preferred?: "top" | "bottom";
}

/**
 * Position a fixed layer against its trigger. Recalculates on scroll (including nested
 * scroll containers), resize and content growth, flips above the trigger when the
 * viewport runs out below, and clamps inside the viewport so it is never half off-screen.
 */
export function useAnchoredLayer(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  layerRef: RefObject<HTMLElement | null>,
  options: LayerOptions = {},
) {
  const { align = "start", matchWidth = false, minWidth = 0, maxWidth = 520, preferred = "bottom" } = options;
  const [state, setState] = useState<{ style: CSSProperties; placement: LayerPlacement }>({
    style: { top: 0, left: 0, visibility: "hidden" },
    placement: { side: preferred, align },
  });

  const measure = useCallback(() => {
    const anchor = anchorRef.current;
    const layer = layerRef.current;
    if (!anchor || !layer) return;
    const rect = anchor.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    const width = Math.min(maxWidth, Math.max(matchWidth ? rect.width : minWidth, Math.min(rect.width, maxWidth)));
    const layerHeight = Math.min(layer.scrollHeight, viewportH - VIEWPORT_GUTTER * 2);

    const spaceBelow = viewportH - rect.bottom - ANCHOR_GAP - VIEWPORT_GUTTER;
    const spaceAbove = rect.top - ANCHOR_GAP - VIEWPORT_GUTTER;
    let side: "top" | "bottom" = preferred;
    if (preferred === "bottom" && spaceBelow < Math.min(layerHeight, 220) && spaceAbove > spaceBelow) side = "top";
    if (preferred === "top" && spaceAbove < Math.min(layerHeight, 220) && spaceBelow > spaceAbove) side = "bottom";

    const available = side === "bottom" ? spaceBelow : spaceAbove;
    const maxHeight = Math.max(140, Math.min(layerHeight, available));

    let left =
      align === "end" ? rect.right - width : align === "center" ? rect.left + rect.width / 2 - width / 2 : rect.left;
    left = Math.max(VIEWPORT_GUTTER, Math.min(left, viewportW - width - VIEWPORT_GUTTER));

    const top = side === "bottom" ? rect.bottom + ANCHOR_GAP : Math.max(VIEWPORT_GUTTER, rect.top - ANCHOR_GAP - maxHeight);

    setState({
      style: {
        position: "fixed",
        top: Math.round(top),
        left: Math.round(left),
        width: Math.round(width),
        maxHeight: Math.round(maxHeight),
        visibility: "visible",
      },
      placement: { side, align },
    });
  }, [anchorRef, layerRef, align, matchWidth, minWidth, maxWidth, preferred]);

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    const frame = requestAnimationFrame(measure);
    const onScroll = () => measure();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    const observer = new ResizeObserver(onScroll);
    if (anchorRef.current) observer.observe(anchorRef.current);
    if (layerRef.current) observer.observe(layerRef.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      observer.disconnect();
    };
  }, [open, measure, anchorRef, layerRef]);

  return state;
}

/** Arrow-key navigation for a menu list. Returns the handler to spread on the container. */
export function useMenuKeys(ref: RefObject<HTMLElement | null>) {
  return useCallback(
    (event: React.KeyboardEvent) => {
      const node = ref.current;
      if (!node) return;
      const items = Array.from(node.querySelectorAll<HTMLElement>("[role='menuitem'], [role='option']")).filter(
        (item) => !item.hasAttribute("disabled"),
      );
      if (items.length === 0) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      const move = (next: number) => {
        event.preventDefault();
        items[(next + items.length) % items.length]!.focus();
      };
      switch (event.key) {
        case "ArrowDown":
          move(index < 0 ? 0 : index + 1);
          break;
        case "ArrowUp":
          move(index < 0 ? items.length - 1 : index - 1);
          break;
        case "Home":
          move(0);
          break;
        case "End":
          move(items.length - 1);
          break;
        default:
          break;
      }
    },
    [ref],
  );
}

export function Popover({
  open,
  onClose,
  anchorRef,
  children,
  className = "",
  label,
  role = "menu",
  align,
  matchWidth,
  minWidth,
  maxWidth,
  preferred,
  autoFocus,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  children: ReactNode;
  className?: string;
  label: string;
  role?: "menu" | "listbox" | "dialog";
  align?: "start" | "end" | "center";
  matchWidth?: boolean;
  minWidth?: number;
  maxWidth?: number;
  preferred?: "top" | "bottom";
  autoFocus?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { style } = useAnchoredLayer(open, anchorRef, ref, { align, matchWidth, minWidth, maxWidth, preferred });
  useDismiss(open, onClose, ref, anchorRef);
  const onKeyDown = useMenuKeys(ref);

  useEffect(() => {
    if (!open || !autoFocus) return;
    const timer = window.setTimeout(() => {
      const node = ref.current?.querySelector<HTMLElement>("[role='menuitem'], [role='option'], input, button");
      node?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, autoFocus]);

  if (!open) return null;
  return (
    <Portal>
      <div
        ref={ref}
        className={`popover ${className}`.trim()}
        style={style}
        role={role}
        aria-label={label}
        onKeyDown={role === "menu" || role === "listbox" ? onKeyDown : undefined}
      >
        {children}
      </div>
    </Portal>
  );
}

export function Modal({
  title,
  description,
  children,
  onClose,
  wide,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  useDialogBehaviour(true, onClose, ref);

  return (
    <Portal>
      <div
        className="modal-backdrop"
        onMouseDown={(event) => event.target === event.currentTarget && onClose()}
      >
        <div
          ref={ref}
          className={`modal${wide ? " wide" : ""}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          tabIndex={-1}
        >
          <div className="modal-head">
            <div>
              <h2 id={titleId}>{title}</h2>
              {description && <p id={descriptionId}>{description}</p>}
            </div>
            <button type="button" className="icon-btn modal-close" onClick={onClose} aria-label="Close dialog">
              <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <div className="modal-body">{children}</div>
        </div>
      </div>
    </Portal>
  );
}
