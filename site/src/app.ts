import { defineSite } from "vaporpress/client";
import { copyCodeOnClick } from "vaporpress/behaviors";
import Layout from "./Layout.vue";
import "virtual:cssforge.css";
import "./site.css";

export default defineSite({
  layout: Layout,
  title: (page) => (page.path === "/" ? page.title : `${page.title} | capnp-typescript`),
  head: (page) => [{ tag: "meta", attrs: { name: "description", content: page.description ?? "" } }],
  enhance: () => {
    if (typeof document === "undefined") return;
    copyCodeOnClick({
      button: "button.install, button.copy-code",
      code: (button) => button.querySelector("code") ?? button.parentElement?.querySelector("code"),
      copied: (button, isCopied) => {
        const label = button.querySelector("span");
        if (label) label.textContent = isCopied ? "Copied" : button.classList.contains("install") ? "" : "Copy";
      },
    });
  },
});
