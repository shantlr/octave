import { useEffect, useState } from "react";

const loadingDelay = 200;

/** True once something has taken long enough to say so. What ends before never flashes an indicator. */
export function useSlow(isWaiting: boolean) {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    if (!isWaiting) return setIsSlow(false);
    const timer = setTimeout(() => setIsSlow(true), loadingDelay);
    return () => clearTimeout(timer);
  }, [isWaiting]);
  return isWaiting && isSlow;
}
