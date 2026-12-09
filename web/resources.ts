import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

export function useLoad<T>(path:string|null, refreshKey?:string, keepValue=false) {
  const [value,setValue] = useState<T>();
  const [error,setError] = useState('');
  const [revision,setRevision] = useState(0);

  const previousPath=useRef(path);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    if(!keepValue||previousPath.current!==path) setValue(undefined);
    previousPath.current=path;
    if(!path) return;
    api<T>(path,'GET',undefined,request.signal)
      .then(result => { if (!request.signal.aborted) setValue(result); })
      .catch(error => { if (!request.signal.aborted) setError(error.message); });
    return () => request.abort();
  },[path,revision,refreshKey,keepValue]);
  return {value,error,reload:()=>setRevision(n=>n+1)};
}
