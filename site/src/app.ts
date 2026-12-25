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
    copyCodeOnClick({ button: ".copy-code", code: (button) => button.parentElement?.querySelector("pre code") });
  },
});
