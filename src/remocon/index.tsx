import React from "react";
import { createRoot } from "react-dom/client"; // tslint:disable-line:no-submodule-imports
import { RelayEnvironmentProvider } from "react-relay";

import environment, { sendIdentity } from "../common/graphqlEnvironment";
import App from "./App";
import { readIdentity } from "./hooks/useUserIdentity";
import "./index.module.scss";
// Defines the var(--…) tokens every other stylesheet consumes. Import order
// doesn't matter (tslint sorts these alphabetically anyway). Custom properties
// resolve where they're used, not where they're parsed, and these are all
// declared on :root, so nothing here competes on specificity.
import "./theme.scss";

sendIdentity(readIdentity);

const container = document.getElementById("root");
const root = createRoot(container!);

root.render(
  <React.StrictMode>
    <RelayEnvironmentProvider environment={environment}>
      <App />
    </RelayEnvironmentProvider>
  </React.StrictMode>,
);
