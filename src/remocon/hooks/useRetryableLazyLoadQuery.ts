import { useContext } from "react";
import { useLazyLoadQuery } from "react-relay";

import QueryRetryContext from "../components/Loader/QueryRetryContext";

// useLazyLoadQuery, except that the "Try again" button of the error boundary
// above it really does send the request again. Use it for every lazy-loaded
// query on the remocon; see QueryRetryContext for why the plain hook doesn't.
const useRetryableLazyLoadQuery: typeof useLazyLoadQuery = (
  query,
  variables,
  options,
) => {
  const retryKey = useContext(QueryRetryContext);
  return useLazyLoadQuery(query, variables, {
    ...options,
    fetchKey: `${retryKey}:${options?.fetchKey ?? ""}`,
  });
};

export default useRetryableLazyLoadQuery;
