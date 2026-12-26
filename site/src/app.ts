import { defineSite } from "vaporpress/client";
import Layout from "./Layout.vue";
import "virtual:cssforge.css";
import "./site.css";

export default defineSite({
  layout: Layout,
  title: (page) => (page.path === "/" ? page.title : `${page.title} | capnp-typescript`),
  head: (page) => [{ tag: "meta", attrs: { name: "description", content: page.description ?? "" } }],
  enhance: () => {
    if (typeof document === "undefined") return;
    const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
    document.addEventListener("click", async (event) => {
      const button = event.target instanceof Element ? event.target.closest("button.install, button.copy-code") : null;
      const code = button?.parentElement?.querySelector("code");
      const label = button?.querySelector("span");
      if (!button || !code || !label) return;
      try {
        await navigator.clipboard.writeText(code.textContent);
        label.textContent = "Copied";
      } catch {
        label.textContent = "Failed";
      }
      const existing = timers.get(button);
      if (existing !== undefined) clearTimeout(existing);
      timers.set(button, setTimeout(() => { label.textContent = button.classList.contains("install") ? "" : "Copy"; }, 1800));
    });
  },
});
