import { createApp } from "vue";
import App from "./App.vue";
import "./style.css";
const standalone =
  new URLSearchParams(location.search).get("standalone") === "1";
document.documentElement.dataset.surface =
  location.protocol === "chrome-extension:"
    ? standalone
      ? "standalone"
      : "popup"
    : "preview";
createApp(App).mount("#app");
