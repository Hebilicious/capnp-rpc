/// <reference types="vite/client" />
declare module "virtual:cssforge.css";
declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent;
  export default component;
}
