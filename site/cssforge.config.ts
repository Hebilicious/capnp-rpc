import { defineConfig } from "@hebilicious/cssforge";

export default defineConfig({
  colors: {
    palette: { value: {} },
    theme: {
      value: {
        light: {
          value: {
            site: {
              value: {
                background: "#f8fbff",
                surface: "#ffffff",
                line: "#cbd8ed",
                ink: "#0b1c3b",
                text: "#293e5e",
                muted: "#526582",
                accent: "#1554ef",
                link: "#1246ce",
                orange: "#ff702f",
                panel: "#0b1c3b",
                signal: "#75dfff",
                amber: "#ffab69",
              },
              settings: { variantNameOnly: true },
            },
          },
        },
      },
    },
  },
});
