import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export const TooltipProvider = BaseTooltip.Provider
export const Tooltip = BaseTooltip.Root
export const TooltipTrigger = BaseTooltip.Trigger

export function TooltipContent({
  className,
  sideOffset = 6,
  side = 'top',
  ...props
}: ComponentProps<typeof BaseTooltip.Popup> & { sideOffset?: number; side?: 'top' | 'right' | 'bottom' | 'left' }) {
  return (
    <BaseTooltip.Portal>
      <BaseTooltip.Positioner side={side} sideOffset={sideOffset} className="z-50 outline-none">
        <BaseTooltip.Popup
          data-slot="tooltip-content"
          className={cn(
            'rounded-lg bg-foreground px-2.5 py-1 text-xs font-medium text-background shadow-md',
            'transition-[opacity,transform] duration-120',
            'data-[starting-style]:scale-96 data-[starting-style]:opacity-0',
            'data-[ending-style]:scale-96 data-[ending-style]:opacity-0',
            className,
          )}
          {...props}
        />
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  )
}
