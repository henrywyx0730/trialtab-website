"use client";

import {
  useCallback,
  useLayoutEffect,
  useRef,
  type TextareaHTMLAttributes,
} from "react";

type AutoSizeTextareaProps = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "rows" | "style" | "value"
> &
  Readonly<{
    value: string;
    // Compact starting height; the field grows to fit its content.
    minRows?: number;
  }>;

// A controlled textarea that grows vertically with its content, so long or
// pasted comments are never clipped and never need an inner scrollbar. It only
// writes the element's inline height (no React state), so typing does not
// cause extra renders, and the caret and selection are left untouched.
export default function AutoSizeTextarea({
  value,
  minRows = 2,
  className = "",
  ...props
}: AutoSizeTextareaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastWidth = useRef(0);

  const resize = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    // Collapsing to "auto" can briefly shorten the page; keep the viewport
    // where the user is so the page does not jump while they type.
    const { scrollX, scrollY } = window;
    element.style.height = "auto";
    const borders = element.offsetHeight - element.clientHeight;
    element.style.height = `${element.scrollHeight + borders}px`;
    if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
      window.scrollTo(scrollX, scrollY);
    }
  }, []);

  // Runs for the initial (possibly saved) value and every later change.
  useLayoutEffect(() => {
    resize();
  }, [value, resize]);

  // Re-measure when the available width changes (window resize, layout
  // switching between one and two columns), since line wrapping changes.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    lastWidth.current = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === lastWidth.current) return;
      lastWidth.current = element.clientWidth;
      resize();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [resize]);

  return (
    <textarea
      {...props}
      ref={ref}
      rows={minRows}
      value={value}
      data-autosize="true"
      className={`resize-none overflow-hidden ${className}`}
    />
  );
}
