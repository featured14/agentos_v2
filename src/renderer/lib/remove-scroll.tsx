import type { ComponentType, ReactNode, Ref } from "react";

/* Stands in for react-remove-scroll in the renderer bundle (see the alias in
   scripts/build.mjs). Radix Select, and modal Popover and DropdownMenu, wrap
   their content in RemoveScroll, which locks page scroll by injecting a
   <style> element; the style-src 'self' CSP refuses it. The window never
   scrolls (only panes inside it do), so the lock has nothing to do: this
   renders the content as RemoveScroll would, without the lock. */
export function RemoveScroll({
  as: As,
  ref,
  children,
}: {
  as: ComponentType<{ ref?: Ref<HTMLElement>; children?: ReactNode }>;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
  allowPinchZoom?: boolean;
  enabled?: boolean;
}) {
  return <As ref={ref}>{children}</As>;
}
