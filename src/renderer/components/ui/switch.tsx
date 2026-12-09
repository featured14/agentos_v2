import { Root, Thumb } from "@radix-ui/react-switch";
import type { ComponentProps } from "react";

export function Switch(props: ComponentProps<typeof Root>) {
  return (
    <Root data-slot="switch" {...props}>
      <Thumb data-slot="switch-thumb" />
    </Root>
  );
}
