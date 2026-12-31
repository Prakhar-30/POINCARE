type Query = { isError: boolean; data: unknown; errorUpdateCount: number };

/** Failed, and still failed while the next poll runs: the library calls a query that never loaded
 *  "loading" again on every retry, so the screen would flip between the two. */
export const queryFailed = (q: Query) => q.isError || (q.data === undefined && q.errorUpdateCount > 0);
