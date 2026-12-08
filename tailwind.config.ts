import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

// Cada chave aponta para uma variável de src/index.css (docs/04-DESIGN.md §1–§5).
// Sem hex aqui: o valor de cada tema mora só no CSS.
export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    // §5: só estes raios (fora do `extend`: `rounded-md`, `rounded-lg` e `rounded` da
    // v1.4 e do Tailwind deixam de existir e não passam despercebidos).
    borderRadius: {
      none: "0",
      sm: "var(--radius-sm)",
      control: "var(--radius-control)",
      tile: "var(--radius-tile)",
      panel: "var(--radius-panel)",
      full: "var(--radius-full)",
    },
    extend: {
      colors: {
        bg: { DEFAULT: "var(--bg)", subtle: "var(--bg-subtle)" },
        surface: { DEFAULT: "var(--surface)", hover: "var(--surface-hover)" },
        border: { DEFAULT: "var(--border)", strong: "var(--border-strong)" },
        text: {
          DEFAULT: "var(--text)",
          muted: "var(--text-muted)",
          faint: "var(--text-faint)",
        },
        primary: {
          DEFAULT: "var(--primary)",
          hover: "var(--primary-hover)",
          foreground: "var(--primary-foreground)",
          soft: "var(--primary-soft)",
          text: "var(--primary-text)",
        },
        success: { DEFAULT: "var(--success)", soft: "var(--success-soft)" },
        warning: { DEFAULT: "var(--warning)", soft: "var(--warning-soft)" },
        danger: { DEFAULT: "var(--danger)", soft: "var(--danger-soft)" },
        info: { DEFAULT: "var(--info)", soft: "var(--info-soft)" },
        nav: { hover: "var(--nav-hover)", ativo: "var(--nav-active-bg)" },
        divisor: "var(--divider)",
        field: "var(--field)",
      },
      fontFamily: {
        sans: ["Aventa", "Aventa Reserva", "system-ui"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      // §3: tamanho / linha / peso
      fontSize: {
        hero: ["60px", { lineHeight: "1.02", letterSpacing: "-0.04em", fontWeight: "700" }],
        title: ["24px", { lineHeight: "32px", fontWeight: "700" }],
        display: ["30px", { lineHeight: "36px", fontWeight: "700" }],
        onboarding: ["24px", { lineHeight: "32px", fontWeight: "600" }],
        h1: ["20px", { lineHeight: "28px", fontWeight: "600" }],
        h2: ["15px", { lineHeight: "22px", fontWeight: "700" }],
        body: ["13px", { lineHeight: "20px", fontWeight: "400" }],
        "body-strong": ["13px", { lineHeight: "20px", fontWeight: "500" }],
        small: ["12px", { lineHeight: "16px", fontWeight: "400" }],
        label: ["12px", { lineHeight: "16px", fontWeight: "500" }],
      },
      boxShadow: {
        popover: "var(--shadow-popover)",
        card: "var(--shadow-card)",
        primary: "var(--shadow-primary)",
        "nav-ativo": "var(--shadow-nav-active)",
      },
      spacing: {
        pagina: "var(--page-gap)",
      },
      width: {
        sidebar: "var(--sidebar-width)",
        "sidebar-collapsed": "var(--sidebar-collapsed)",
        control: "var(--control-height)",
        botao: "var(--button-height)",
        toggle: "var(--toggle-width)",
      },
      height: {
        row: "var(--row-height)",
        control: "var(--control-height)",
        "control-sm": "var(--control-height-sm)",
        botao: "var(--button-height)",
        campo: "var(--field-height)",
        touch: "var(--touch-height)",
        toggle: "var(--toggle-height)",
      },
      minHeight: {
        touch: "var(--touch-height)",
      },
      minWidth: {
        touch: "var(--touch-height)",
      },
      maxWidth: {
        "modal-sm": "var(--modal-width-sm)",
        "modal-md": "var(--modal-width-md)",
      },
    },
  },
  plugins: [tailwindcssAnimate],
} satisfies Config;
