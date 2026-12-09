import { Root, Item, Indicator } from "@radix-ui/react-radio-group";
import type { ComponentProps } from "react";

export const RadioGroup = Root;
export function RadioGroupItem(props: ComponentProps<typeof Item>) {
  return (
    <Item data-slot="radio-group-item" {...props}>
      <Indicator data-slot="radio-indicator" />
    </Item>
  );
}
