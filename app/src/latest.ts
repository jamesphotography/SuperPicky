/**
 * 连续发出的请求只认最后一次：每次开始时取一个判断函数，答案回来后用它看自己是否仍是最新的。
 * Only the newest of several requests counts: take a check when one starts, and ask it once the
 * answer is back.
 */
export function latestGate(): () => () => boolean {
  let newest = 0;
  return () => {
    const mine = ++newest;
    return () => mine === newest;
  };
}
