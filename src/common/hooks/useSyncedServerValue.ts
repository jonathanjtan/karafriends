import { useEffect, useRef, useState } from "react";
import { requestSubscription, useMutation } from "react-relay";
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
  // Held is the newest remote value that came in since the last step.
  const steps = useRef<{ inFlight: number; held: { value: TValue } | null }>({
    inFlight: 0,
    held: null,
  });

  useEffect(() => {
    function applyRemoteValue(remoteValue: TValue) {
      if (steps.current.inFlight > 0)
        steps.current.held = { value: remoteValue };
      else setLocalValue(remoteValue);
    }

    function handleVisibilityChange() {
      if (document.hidden) {
        return;
      }

      query.refetch();
    }

    function handleReconnect() {
      // A step sent while the connection was going can hang for minutes, and the
      // value on screen would stay as old as that.
      steps.current = { inFlight: 0, held: null };
      handleVisibilityChange();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener(WS_RECONNECTED_EVENT, handleReconnect);

    const query = fetchQueryWithRetry<TQuery>(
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
      window.removeEventListener(WS_RECONNECTED_EVENT, handleReconnect);

      query.unsubscribe();
      subscription.dispose();
    };
  }, []);

  const setValue = (newValue: TValue) => {
    setLocalValue(newValue);
    if (!config.stepped) {
      commit({ variables: config.makeMutationVariables(newValue) });
      return;
    }

    const current = steps.current;
    current.inFlight++;
    current.held = null;
    const onSettled = () => {
      current.inFlight--;
      if (current.inFlight > 0 || current.held === null) return;
      setLocalValue(current.held.value);
      current.held = null;
    };
    commit({
      variables: config.makeMutationVariables(newValue),
      onCompleted: onSettled,
      onError: onSettled,
    });
  };

  return { value, setValue };
}
