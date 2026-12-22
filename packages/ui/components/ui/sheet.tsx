"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"

import { cn } from "@multica/ui/lib/utils"
import { Button } from "@multica/ui/components/ui/button"
import { usePopupVisibility, useScopedPopup } from "./popup-visibility"
import { XIcon } from "lucide-react"
import { PopupMaximize, PopupSizeContext, PopupSizeLifecycleContext, usePopupSize, usePopupSizeLifecycle, type PopupSizeProps } from "./popup-size"

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  const scope = useScopedPopup(props)
  const lifecycle = usePopupSizeLifecycle(props.onOpenChangeComplete)
  return <PopupSizeLifecycleContext.Provider value={lifecycle.closedCount}>
    <SheetPrimitive.Root data-slot="sheet" {...props} {...scope} onOpenChangeComplete={lifecycle.onComplete} />
  </PopupSizeLifecycleContext.Provider>
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  const visible = usePopupVisibility()
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-modal bg-black/10 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
        className
      )}
      {...props}
      {...(!visible ? { hidden: true } : {})}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  maximized,
  onMaximizedChange,
  showMaximizeButton = true,
  ...props
}: SheetPrimitive.Popup.Props & PopupSizeProps & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
}) {
  const visible = usePopupVisibility()
  const size = usePopupSize({ maximized, onMaximizedChange })
  return (
    <PopupSizeContext.Provider value={size}>
      <SheetPortal>
        <SheetOverlay />
        <SheetPrimitive.Popup
          data-slot="sheet-content"
          data-side={side}
          data-popup-size=""
          data-maximized={size.maximized}
          data-popup-controls={showMaximizeButton && showCloseButton ? "both" : showMaximizeButton || showCloseButton ? "single" : undefined}
          className={cn(
            "group/popup max-h-dvh overflow-y-auto",
            "fixed z-modal flex flex-col gap-4 border-surface-border bg-surface-raised bg-clip-padding text-body text-popover-foreground shadow-floating transition duration-200 ease-in-out data-ending-style:opacity-0 data-starting-style:opacity-0 data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=bottom]:data-ending-style:translate-y-[2.5rem] data-[side=bottom]:data-starting-style:translate-y-[2.5rem] data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=left]:data-ending-style:translate-x-[-2.5rem] data-[side=left]:data-starting-style:translate-x-[-2.5rem] data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=right]:data-ending-style:translate-x-[2.5rem] data-[side=right]:data-starting-style:translate-x-[2.5rem] data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=top]:data-ending-style:translate-y-[-2.5rem] data-[side=top]:data-starting-style:translate-y-[-2.5rem] data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
            className
          )}
          {...props}
          {...(!visible ? { hidden: true, inert: true, "aria-hidden": true } : {})}
          finalFocus={visible ? props.finalFocus : false}
        >
          {children}
          {(showMaximizeButton || showCloseButton) && (
            <div data-slot="popup-controls" className="absolute top-2 right-2 z-10 flex items-center gap-1">
              {showMaximizeButton && <PopupMaximize />}
              {showCloseButton && (
                <SheetPrimitive.Close
                  data-slot="sheet-close"
                  render={
                    <Button
                      variant="ghost"
                      className="max-sm:size-11 pointer-coarse:size-11"
                      size="icon-sm"
                    />
                  }
                >
                  <XIcon />
                  <span className="sr-only">Close</span>
                </SheetPrimitive.Close>
              )}
            </div>
          )}
        </SheetPrimitive.Popup>
      </SheetPortal>
    </PopupSizeContext.Provider>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex shrink-0 flex-col gap-0.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex shrink-0 flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "font-heading text-title-sm font-medium text-foreground",
        className
      )}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-body text-muted-foreground", className)}
      {...props}
    />
  )
}

const SheetMaximize = PopupMaximize

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetMaximize,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
