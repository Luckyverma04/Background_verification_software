import { useCallback, useEffect, useRef, useState } from "react";
import { errMsg } from "../api/client";

// Runs an async loader on mount and exposes { data, loading, error, reload }
export default function useAsync(loader, deps = []) {
  const request = useRef(0);
  const [state, setState] = useState({ data: null, loading: true, error: null });

  const load = useCallback(async () => {
    const version = ++request.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await loader();
      if (version === request.current) setState({ data, loading: false, error: null });
    } catch (e) {
      if (version === request.current) setState({ data: null, loading: false, error: errMsg(e) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => { load(); return () => { request.current++; }; }, [load]);
  return { ...state, reload: load };
}
