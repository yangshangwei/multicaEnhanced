"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "@multica/ui/lib/utils"
import { usePopupVisibility, useScopedPopup } from "./popup-visibility"
import { Button } from "@multica/ui/components/ui/button"
import { XIcon } from "lucide-react"
import { PopupMaximize, PopupSizeContext, PopupSizeLifecycleContext, usePopupSize, usePopupSizeLifecycle, type PopupSizeProps } from "./popup-size"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  const scope = useScopedPopup(props)
  const lifecycle = usePopupSizeLifecycle(props.onOpenChangeComplete)
  return <PopupSizeLifecycleContext.Provider value={lifecycle.closedCount}>
    <DialogPrimitive.Root data-slot="dialog" {...props} {...scope} onOpenChangeComplete={lifecycle.onComplete} />
  </PopupSizeLifecycleContext.Provider>
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  const visible = usePopupVisibility()
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-modal bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
      {...(!visible ? { hidden: true } : {})}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  keepMounted = false,
  closeLabel = "Close",
  maximized,
  onMaximizedChange,
  showMaximizeButton = true,
  maximizeLabel,
  restoreLabel,
  ...props
}: DialogPrimitive.Popup.Props & PopupSizeProps & {
  showCloseButton?: boolean
  keepMounted?: boolean
  closeLabel?: string
  maximizeLabel?: string
  restoreLabel?: string
}) {
  const visible = usePopupVisibility()
  const size = usePopupSize({ maximized, onMaximizedChange })
  return (
    <PopupSizeContext.Provider value={size}>
      <DialogPortal keepMounted={keepMounted}>
        <DialogOverlay />
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          data-popup-size=""
          data-maximized={size.maximized}
          data-popup-controls={showMaximizeButton && showCloseButton ? "both" : showMaximizeButton || showCloseButton ? "single" : undefined}
          className={cn(
            "group/popup fixed top-1/2 left-1/2 z-modal flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-xl bg-surface-raised p-4 text-body text-popover-foreground shadow-floating ring-1 ring-surface-border duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className
          )}
          {...props}
          {...(!visible ? { hidden: true, inert: true, "aria-hidden": true } : {})}
          finalFocus={visible ? props.finalFocus : false}
        >
          {children}
          {(showMaximizeButton || showCloseButton) && (
            <div data-slot="popup-controls" className="absolute top-2 right-2 z-10 flex items-center gap-1">
              {showMaximizeButton && <PopupMaximize maximizeLabel={maximizeLabel} restoreLabel={restoreLabel} />}
              {showCloseButton && (
                <DialogPrimitive.Close
                  data-slot="dialog-close"
                  render={
                    <Button
                      variant="ghost"
                      className="max-sm:size-11 pointer-coarse:size-11"
                      size="icon-sm"
                    />
                  }
                  aria-label={closeLabel}
                >
                  <XIcon />
                  <span className="sr-only">{closeLabel}</span>
                </DialogPrimitive.Close>
              )}
            </div>
          )}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </PopupSizeContext.Provider>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex shrink-0 flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-body" className={cn("min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain", className)} {...props} />
}

const DialogMaximize = PopupMaximize

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex shrink-0 flex-col-reverse gap-2 rounded-b-xl border-t border-surface-border bg-surface-hover/70 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-title-sm leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-body text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogBody,
  DialogMaximize,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
