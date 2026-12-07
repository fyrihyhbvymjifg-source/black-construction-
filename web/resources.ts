import { useEffect, useState } from 'react';
import { api } from './api.js';

export function useLoad<T>(path:string, refreshKey?:string) {
  const [value,setValue] = useState<T>();
  const [error,setError] = useState('');
  const [revision,setRevision] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setError('');
    setValue(undefined);
    api<T>(path,'GET',undefined,request.signal)
      .then(result => { if (!request.signal.aborted) setValue(result); })
      .catch(error => { if (!request.signal.aborted) setError(error.message); });
    return () => request.abort();
  },[path,revision,refreshKey]);
  return {value,error,reload:()=>setRevision(n=>n+1)};
}
