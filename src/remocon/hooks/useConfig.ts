import { useEffect, useState } from "react";
import { fetchQuery, graphql } from "react-relay";

import environment, {
  WS_RECONNECTED_EVENT,
} from "../../common/graphqlEnvironment";
import fetchQueryWithRetry from "../../common/hooks/fetchQueryWithRetry";
import { useConfigQuery } from "./__generated__/useConfigQuery.graphql";

const configQuery = graphql`
  query useConfigQuery {
    config {
      adminNicks
      adminDeviceIds
      supervisedMode
    }
  }
`;

type ConfigType = useConfigQuery["response"]["config"];

export default function useConfig() {
  const [config, setConfig] = useState<ConfigType | undefined>(undefined);

  useEffect(() => {
    // The app reads its config when it starts, so the answer can only change
    // over a restart.
    function handleReconnected() {
      fetchQuery<useConfigQuery>(environment, configQuery, {}).subscribe({
        next: (response: useConfigQuery["response"]) =>
          setConfig(response.config),
      });
    }

    window.addEventListener(WS_RECONNECTED_EVENT, handleReconnected);

    const initialQuery = fetchQueryWithRetry<useConfigQuery>(
      environment,
      configQuery,
      {},
      (response) => setConfig(response.config),
    );

    return () => {
      window.removeEventListener(WS_RECONNECTED_EVENT, handleReconnected);
      initialQuery.unsubscribe();
    };
  }, []);

  return config;
}
