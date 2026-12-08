"use client"

import * as React from "react"
import * as SwitchPrimitives from "@radix-ui/react-switch"

import { cn } from "@/lib/utils"

const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => (
  // Área de toque: no celular (< 768 px) o rótulo em volta dá 40×40 e tocar
  // nele aciona o switch; no desktop a caixa do rótulo some (contents).
  <label className="contents max-md:inline-flex max-md:h-10 max-md:min-w-10 max-md:shrink-0 max-md:cursor-pointer max-md:items-center max-md:justify-center">
  <SwitchPrimitives.Root
    className={cn(
      "peer inline-flex h-toggle w-toggle shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary dark:data-[state=checked]:bg-primary-text data-[state=unchecked]:bg-border-strong",
      className
    )}
    {...props}
    ref={ref}
  >
    <SwitchPrimitives.Thumb
      className={cn(
        "pointer-events-none block h-3.5 w-3.5 rounded-full bg-primary-foreground ring-0 transition-transform duration-150 ease-out dark:data-[state=checked]:bg-bg data-[state=checked]:translate-x-3.5 data-[state=unchecked]:translate-x-0"
      )}
    />
  </SwitchPrimitives.Root>
  </label>
))
Switch.displayName = SwitchPrimitives.Root.displayName

export { Switch }
