import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { SecondScreen } from "./SecondScreenView";
import { isSecondScreen } from "./secondScreen";
import "./styles.css";
import "./i18n";
import "./settings";
import { blockStrayFileDrops } from "./folderDrop";

blockStrayFileDrops();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isSecondScreen(window.location.search) ? <SecondScreen /> : <App />}
  </React.StrictMode>,
);
