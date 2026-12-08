import * as React from "react"

// F142 · Esc em camadas empilhadas (Dialog, AlertDialog e Sheet deste components/ui): fecha só a
// de cima, toda vez. O Radix 1.1.11 decide quem atende o Esc pelo `index` do último render contra o
// `layers.size` de agora (react-dismissable-layer/dist/index.mjs:60); logo depois de abrir uma
// camada sobre outra, por um render, a de baixo ainda se acha a mais alta (fecha a de baixo) ou
// nenhuma se acha (o Esc não fecha nada). F128 é o mesmo intervalo com um modal só.
// Aqui, uma pilha das camadas abertas na ordem em que montaram, atualizada no próprio commit
// (useLayoutEffect, antes de qualquer tecla seguinte):
//  - a camada que o Radix dá como a mais alta, mas não é a do topo da pilha, não fecha: fecha a
//    do topo;
//  - Esc de dentro da camada do topo que o Radix não atendeu: ela mesma fecha.
// Fora do intervalo, quem atende é o Radix, como sempre. Sem patch no Radix (decisão do F128); a
// correção na raiz seria um Radix que conte a camada no mesmo render.

type Camada = { no: HTMLElement; fechar: () => void }
const pilha: Camada[] = []
const topo = (): Camada | null => pilha[pilha.length - 1] ?? null

const FecharDaCamada = React.createContext<React.MutableRefObject<(() => void) | null> | null>(null)

/** A raiz (Root) com o `onOpenChange(false)` à mão do conteúdo dela. */
export function raizDaCamada<P extends { onOpenChange?: (aberto: boolean) => void; children?: React.ReactNode }>(Raiz: React.ComponentType<P>) {
  function RaizDaCamada(props: P) {
    const fechar = React.useRef<(() => void) | null>(null)
    fechar.current = props.onOpenChange ? () => props.onOpenChange?.(false) : null
    return (
      <FecharDaCamada.Provider value={fechar}>
        <Raiz {...props} />
      </FecharDaCamada.Provider>
    )
  }
  return RaizDaCamada
}

/** Para o Content: entra na pilha ao montar e devolve o ref e os dois tratadores do Esc. */
export function useEscDaCamada<T extends HTMLElement>(
  ref: React.ForwardedRef<T>,
  onEscapeKeyDown: ((e: KeyboardEvent) => void) | undefined,
  onKeyDown: React.KeyboardEventHandler<T> | undefined,
) {
  const fechar = React.useContext(FecharDaCamada)
  const [no, setNo] = React.useState<T | null>(null)
  const refs = React.useCallback(
    (el: T | null) => {
      setNo(el)
      if (typeof ref === "function") ref(el)
      else if (ref) ref.current = el
    },
    [ref],
  )
  React.useLayoutEffect(() => {
    if (!no || !fechar) return
    const camada: Camada = { no, fechar: () => fechar.current?.() }
    pilha.push(camada)
    return () => {
      const i = pilha.indexOf(camada)
      if (i >= 0) pilha.splice(i, 1)
    }
  }, [no, fechar])

  const aoEsc = (e: KeyboardEvent) => {
    onEscapeKeyDown?.(e)
    const t = topo()
    if (e.defaultPrevented || !no || !t || t.no === no) return
    e.preventDefault()
    t.fechar()
  }
  const aoTecla = (e: React.KeyboardEvent<T>) => {
    onKeyDown?.(e)
    // Tecla de um popover ou select em portal (fora do nó) não é desta camada.
    if (e.key !== "Escape" || e.defaultPrevented || !no || !no.contains(e.target as Node)) return
    const t = topo()
    if (t?.no !== no) return
    e.preventDefault()
    t.fechar()
  }
  return { ref: refs, onEscapeKeyDown: aoEsc, onKeyDown: aoTecla }
}
