import type { ComponentProps } from "react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../components/ui/tooltip";

export function HintButton({ hint, ...button }: ComponentProps<"button"> & { hint: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button {...button} />} />
      <TooltipPopup className="max-w-sm break-words">{hint}</TooltipPopup>
    </Tooltip>
  );
}
