import { createContext } from "react";

// Which attempt a query under the nearest QueryErrorBoundary belongs to. Relay
// holds on to a failed query's error for minutes and rethrows it to anything
// that asks for the same query again, so a retry is only a retry if it asks
// under a new key. Read it through useRetryableLazyLoadQuery.
const QueryRetryContext = createContext(0);

export default QueryRetryContext;
