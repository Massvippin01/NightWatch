import type { Config } from "tailwindcss";

/* One cool "mist" neutral scale for both slate and zinc, so every zinc/slate
   class in the app lands on the Sky palette instead of plain grey. */
const mist = {
  50: "#F4F7FD",
  100: "#EEF3FC",
  200: "#E2E8F4",
  300: "#CBD4E6",
  400: "#98A3BE",
  500: "#66728F",
  600: "#5B6787",
  700: "#414C6B",
  800: "#2A3453",
  900: "#18213F",
  950: "#0B1533",
};

const config: Config = {
  // The product is light-only; nothing ever adds the `dark` class, so dark: variants stay inert.
  darkMode: "class",
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-geist-sans)", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        mono: ["var(--font-geist-mono)", "ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
        display: ["var(--font-display)", "var(--font-geist-sans)", "ui-sans-serif", "sans-serif"],
      },
      colors: {
        zinc: mist,
        slate: mist,
        // periwinkle primary: 600 is the brand blue, 700 the readable text/hover tone
        sky: {
          50: "#F3F7FF",
          100: "#E8EFFE",
          200: "#D3E0FD",
          300: "#ABC3FB",
          400: "#7FA0F8",
          500: "#5A85F7",
          600: "#3B6CF6",
          700: "#2F5BE0",
          800: "#2549B8",
          900: "#1F3B8F",
          950: "#142659",
        },
        emerald: {
          50: "#ECFDF3",
          100: "#D1FADF",
          200: "#A6F4C5",
          300: "#6CE9A6",
          400: "#32D583",
          500: "#12B76A",
          600: "#039855",
          700: "#027A48",
          800: "#05603A",
          900: "#054F31",
          950: "#053321",
        },
        red: { 500: "#E5484D" },
        orange: {
          50: "#FFF3EC",
          100: "#FFE3D3",
          200: "#FFC4A6",
          300: "#FF9C6E",
          400: "#FF7E45",
          500: "#FF6B2C",
          600: "#E8551C",
          700: "#C2410C",
          800: "#983514",
          900: "#7A2E14",
          950: "#421407",
        },
      },
      borderRadius: {
        // hierarchy: inputs/buttons 12px, rows 14px, panels 20px, pills full
        lg: "0.75rem",
        xl: "0.875rem",
        "2xl": "1.25rem",
      },
      boxShadow: {
        card: "0 1px 2px rgba(16,24,64,0.04), 0 4px 16px -8px rgba(16,24,64,0.08)",
        lift: "0 2px 4px rgba(16,24,64,0.05), 0 12px 28px -12px rgba(16,24,64,0.16)",
        float: "0 2px 6px rgba(16,24,64,0.06), 0 24px 56px -16px rgba(16,24,64,0.22)",
        highlight: "inset 0 1px 0 rgba(255,255,255,0.22)",
      },
      fontVariantNumeric: {
        tabular: "tabular-nums",
      },
    },
  },
  plugins: [],
};

export default config;
