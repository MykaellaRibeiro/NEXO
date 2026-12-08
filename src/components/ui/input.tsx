import * as React from "react"

import { cn } from "@/lib/utils"

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {}

// docs/04-DESIGN.md §7. Erro: `aria-invalid` liga a borda `--danger`.
const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex h-control w-full rounded-control border border-border-strong bg-surface px-2.5 text-body text-text transition-colors duration-150 ease-out placeholder:text-text-faint focus-visible:border-primary-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text focus-visible:ring-offset-2 focus-visible:ring-offset-bg aria-[invalid=true]:border-danger disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:h-touch",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
