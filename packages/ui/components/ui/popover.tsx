"use client"

import * as React from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"

import { cn } from "@multica/ui/lib/utils"
import { usePopupVisibility, useScopedPopup } from "./popup-visibility"

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  const scope = useScopedPopup(props)
  return <PopoverPrimitive.Root data-slot="popover" {...props} {...scope} />
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  anchor,
  keepMounted,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "anchor"
  > &
  // Keep the popup in the DOM while closed. Needed when the content hosts a
  // modal (confirm dialog / transcript) that opens on click: without it the
  // popup unmounts the moment focus leaves for the dialog, tearing the dialog
  // down with it.
  Pick<PopoverPrimitive.Portal.Props, "keepMounted">) {
  const visible = usePopupVisibility()
  return (
    <PopoverPrimitive.Portal keepMounted={keepMounted}>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        anchor={anchor}
        className="isolate z-popover"
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            // Close without exit animations: Base UI awaits `getAnimations()`
            // with `treatAbortedAsFinished = false`, so an aborted exit
            // animation (observed on Windows Electron when selection triggers
            // reflow/reposition) leaves the closed popup mounted indefinitely.
            "z-popover flex w-72 origin-(--transform-origin) flex-col gap-2.5 rounded-lg bg-surface-raised p-2.5 text-body text-popover-foreground shadow-menu ring-1 ring-surface-border outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-none data-closed:transition-none",
            className
          )}
          {...props}
          hidden={!visible || props.hidden}
          inert={!visible || props.inert}
          aria-hidden={!visible || props["aria-hidden"]}
          finalFocus={visible ? props.finalFocus : false}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-body", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("font-heading font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
