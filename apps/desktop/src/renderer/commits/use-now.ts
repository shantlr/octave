import { useEffect, useState } from "react";

/** Ages go on while the page is open. */
export function useNow(since: number | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [since]);
  return now;
}
