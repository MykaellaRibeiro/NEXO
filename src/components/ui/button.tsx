import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { LoaderCircle } from "lucide-react"

import { cn } from "@/lib/utils"

// docs/04-DESIGN.md §6. Um `primary` por tela.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control text-body-strong transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:min-h-touch [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground shadow-primary hover:bg-primary-hover",
        secondary: "border border-border-strong bg-surface text-text hover:bg-surface-hover",
        ghost: "text-text-muted hover:bg-surface-hover hover:text-text",
        danger: "border border-danger text-danger hover:bg-danger-soft",
      },
      size: {
        md: "h-botao px-4",
        sm: "h-control-sm px-2.5",
        icon: "h-control w-control [@media(pointer:coarse)]:min-w-touch",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
  // docs/03-FLUXO.md §2: desabilitado, mesmo rótulo, spinner 16 px à esquerda.
  carregando?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, carregando = false, disabled, children, ...props }, ref) => {
    const classes = cn(buttonVariants({ variant, size, className }))
    // Slot exige um filho só: com `asChild` não há spinner.
    if (asChild) {
      return <Slot className={classes} ref={ref} {...props}>{children}</Slot>
    }
    return (
      <button
        className={classes}
        ref={ref}
        disabled={disabled || carregando}
        aria-busy={carregando || undefined}
        {...props}
      >
        {carregando && <LoaderCircle className="animate-spin" aria-hidden="true" />}
        {children}
      </button>
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
