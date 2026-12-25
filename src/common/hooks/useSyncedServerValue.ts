import { useEffect, useRef, useState } from "react";
import { fetchQuery, requestSubscription, useMutation } from "react-relay";
import {
  GraphQLTaggedNode,
  MutationParameters,
  OperationType,
} from "relay-runtime";

import environment, { WS_RECONNECTED_EVENT } from "../graphqlEnvironment";
import fetchQueryWithRetry from "./fetchQueryWithRetry";

// Shared plumbing for a setting that lives in the main process and stays
// live-synced across every renderer/remocon client: initial fetch (with
// retry), refetch on tab focus and on WS reconnect, a subscription for
// remote changes, and an immediate (undebounced) mutation for local changes.
// Relay requires the graphql`` documents to be static, so each concrete hook
// declares its own three operations and hands them in here. Sliders use
// useSyncedServerFloat instead, which adds commit debouncing.
export default function useSyncedServerValue<
  TQuery extends OperationType,
  TMutation extends MutationParameters,
  TSubscription extends OperationType,
  TValue,
>(config: {
  query: GraphQLTaggedNode;
  getQueryValue: (response: TQuery["response"]) => TValue;
  mutation: GraphQLTaggedNode;
  makeMutationVariables: (value: TValue) => TMutation["variables"];
  subscription: GraphQLTaggedNode;
  getSubscriptionValue: (response: TSubscription["response"]) => TValue;
  defaultValue: TValue;
  // For a value that people step up and down. The next step is counted from the
  // one on screen, so while a step is on its way to the server, the echo of an
  // earlier one must not take its place.
  stepped?: boolean;
}) {
  const [value, setLocalValue] = useState<TValue>(config.defaultValue);
  const [commit] = useMutation<TMutation>(config.mutation);
  const stepsInFlight = useRef(0);
  // The newest remote value that came in since the last step.
  const heldValue = useRef<{ value: TValue } | null>(null);

  useEffect(() => {
    function applyRemoteValue(remoteValue: TValue) {
      if (stepsInFlight.current > 0) heldValue.current = { value: remoteValue };
      else setLocalValue(remoteValue);
    }

    function handleVisibilityChange() {
      if (document.hidden) {
        return;
      }

      fetchQuery<TQuery>(environment, config.query, {}).subscribe({
        next: (response: TQuery["response"]) =>
          applyRemoteValue(config.getQueryValue(response)),
      });
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener(WS_RECONNECTED_EVENT, handleVisibilityChange);

    const initialQuery = fetchQueryWithRetry<TQuery>(
      environment,
      config.query,
      {},
      (response) => applyRemoteValue(config.getQueryValue(response)),
    );

    const subscription = requestSubscription<TSubscription>(environment, {
      subscription: config.subscription,
      variables: {},
      onNext: (response) => {
        if (response) applyRemoteValue(config.getSubscriptionValue(response));
      },
    });

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener(WS_RECONNECTED_EVENT, handleVisibilityChange);

      initialQuery.unsubscribe();
      subscription.dispose();
    };
  }, []);

  const setValue = (newValue: TValue) => {
    setLocalValue(newValue);
    if (!config.stepped) {
      commit({ variables: config.makeMutationVariables(newValue) });
      return;
    }

    stepsInFlight.current++;
    heldValue.current = null;
    const onSettled = () => {
      stepsInFlight.current--;
      if (stepsInFlight.current > 0 || heldValue.current === null) return;
      setLocalValue(heldValue.current.value);
      heldValue.current = null;
    };
    commit({
      variables: config.makeMutationVariables(newValue),
      onCompleted: onSettled,
      onError: onSettled,
    });
  };

  return { value, setValue };
}
