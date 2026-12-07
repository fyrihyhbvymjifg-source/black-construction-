import type { Kind } from './api.js';

type Stage = 'start'|'end';
export type DraftPhoto = {file:File;key:string;uploadedAt?:number};
export type ReportDraft = {
  requestId:string;
  reportVersion?:number;
  step:number;
  kind:Kind;
  account:string;
  cooldown:string;
  assignment:string;
  photos:Partial<Record<Stage,DraftPhoto>>;
};
type Stored = {key:string;draft:ReportDraft|null;submitted?:string};

let database:Promise<IDBDatabase>|undefined;
function openDrafts() {
  database ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('black-construction-reports',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('drafts',{keyPath:'key'});
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();database=undefined;};
      resolve(db);
    };
    request.onerror=()=>reject(request.error);
  }).catch((failure:unknown)=>{database=undefined;throw failure;});
  return database;
}

export async function readDraft(key:string):Promise<ReportDraft|null> {
  const db=await openDrafts();
  return new Promise((resolve,reject)=>{
    const read=db.transaction('drafts').objectStore('drafts').get(key);
    read.onsuccess=()=>resolve((read.result as Stored|undefined)?.draft??null);
    read.onerror=()=>reject(read.error);
  });
}

async function changeDraft(key:string,update:(value:Stored|undefined)=>Stored|undefined):Promise<void> {
  const db=await openDrafts();
  return new Promise((resolve,reject)=>{
    const transaction=db.transaction('drafts','readwrite');
    const store=transaction.objectStore('drafts');
    const read=store.get(key);
    read.onsuccess=()=>{
      const next=update(read.result as Stored|undefined);
      if(next) store.put(next);
    };
    transaction.oncomplete=()=>resolve();
    transaction.onabort=()=>reject(transaction.error);
  });
}

export function saveDraft(key:string,draft:ReportDraft) {
  return changeDraft(key,previous=>previous?.submitted===draft.requestId?undefined:{key,draft,submitted:previous?.submitted});
}

export function finishDraft(key:string,requestId:string) {
  return changeDraft(key,previous=>({
    key,submitted:requestId,draft:previous?.draft?.requestId===requestId?null:previous?.draft??null,
  }));
}
