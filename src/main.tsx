// First, before App: index.css names Tailwind's cascade layers, and React Flow's stylesheet, which App
// reaches, puts its rules in a layer of its own. A layer named later ranks higher, so this order
// keeps React Flow's styles for its controls and handles above Tailwind's reset.
import "./index.css";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { installContextMenuPolicy } from "./slices/overlay/contextMenuPolicy";
// Starts this run's feature tracker
import "./feature-tracking/tracker.ts";

// Once, before the first render: no right-click anywhere shows WebView2's own menu.
installContextMenuPolicy(document, { dev: import.meta.env.DEV });

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
