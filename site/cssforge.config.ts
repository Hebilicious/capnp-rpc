import { defineConfig } from "@hebilicious/cssforge";

export default defineConfig({
  colors: {
    palette: { value: {} },
    theme: {
      value: {
        dark: {
          value: {
            site: {
              value: {
                background: "#080b12",
                surface: "#101622",
                line: "#243044",
                paper: "#eef4fc",
                text: "#c6d3e6",
                muted: "#8797b2",
                accent: "#38bdf8",
                ink: "#0ea5e9",
                link: "#7dd3fc",
                amber: "#fbbf24",
                emerald: "#34d399",
                rose: "#fb7185",
              },
              settings: { variantNameOnly: true },
            },
          },
        },
      },
    },
  },
});
