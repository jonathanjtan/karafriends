import { graphql } from "react-relay";

import useSyncedServerValue from "./useSyncedServerValue";
import { useBreakEndsAtMutation } from "./__generated__/useBreakEndsAtMutation.graphql";
import { useBreakEndsAtQuery } from "./__generated__/useBreakEndsAtQuery.graphql";
import { useBreakEndsAtSubscription } from "./__generated__/useBreakEndsAtSubscription.graphql";

const breakEndsAtQuery = graphql`
  query useBreakEndsAtQuery {
    breakEndsAt
  }
`;

const breakEndsAtMutation = graphql`
  mutation useBreakEndsAtMutation($endsAt: Float) {
    setBreakEndsAt(endsAt: $endsAt)
  }
`;

const breakEndsAtStepMutation = graphql`
  mutation useBreakEndsAtStepMutation($by: Float!) {
    stepBreakEndsAt(by: $by)
  }
`;

const breakEndsAtSubscription = graphql`
  subscription useBreakEndsAtSubscription {
    breakEndsAtChanged
  }
`;

// Epoch ms when the current break ends, or null when not on break. While a
// break is active the renderer holds on the intermission screen instead of
// starting the next song. Lives in the main process and stays live-synced
// across every renderer/remocon client; set at most once per tap, so commits
// go out immediately (no debounce).
export default function useBreakEndsAt() {
  const {
    value: breakEndsAt,
    setValue: setBreakEndsAt,
    stepValue: stepBreakEndsAt,
  } = useSyncedServerValue<
    useBreakEndsAtQuery,
    useBreakEndsAtMutation,
    useBreakEndsAtSubscription,
    number | null
  >({
    query: breakEndsAtQuery,
    getQueryValue: (response) => response.breakEndsAt ?? null,
    mutation: breakEndsAtMutation,
    makeMutationVariables: (endsAt) => ({ endsAt }),
    subscription: breakEndsAtSubscription,
    getSubscriptionValue: (response) => response.breakEndsAtChanged ?? null,
    defaultValue: null,
    // Never below "now", since a deadline in the past would read as a negative
    // countdown.
    step: {
      mutation: breakEndsAtStepMutation,
      apply: (endsAt, by) =>
        endsAt === null ? null : Math.max(endsAt + by, Date.now()),
    },
  });

  return { breakEndsAt, setBreakEndsAt, stepBreakEndsAt };
}
