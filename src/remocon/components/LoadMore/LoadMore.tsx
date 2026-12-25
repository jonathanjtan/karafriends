import React, { useState } from "react";
import { LoadMoreFn } from "react-relay";
import { OperationType } from "relay-runtime";

import Button from "../Button";
import Loader from "../Loader";
import * as loaderStyles from "../Loader/Loader.module.scss";

interface Props {
  count: number;
  hasNext: boolean;
  isLoadingNext: boolean;
  loadNext: LoadMoreFn<OperationType>;
  // The catalogs that didn't answer the last page of a merged search. The
  // notice about them is at the top of the list, out of sight from here.
  unavailable?: ReadonlyArray<string>;
}

// The "More" button under a paginated list.
const LoadMore = ({
  count,
  hasNext,
  isLoadingNext,
  loadNext,
  unavailable = [],
}: Props) => {
  const [asked, setAsked] = useState(false);
  const [failed, setFailed] = useState(false);

  if (isLoadingNext) return <Loader />;
  if (!hasNext) return null;

  const problem = failed
    ? "That didn't load."
    : asked && unavailable.length > 0
      ? `${unavailable.join(" and ")} didn't answer.`
      : null;

  return (
    <>
      {problem && (
        <p className={loaderStyles.queryError}>{problem} Try More again.</p>
      )}
      <Button
        full
        onClick={() => {
          setAsked(true);
          // A page that fails changes nothing on screen. This callback is the
          // only place Relay says so.
          loadNext(count, { onComplete: (error) => setFailed(error !== null) });
        }}
      >
        More
      </Button>
    </>
  );
};

export default LoadMore;
