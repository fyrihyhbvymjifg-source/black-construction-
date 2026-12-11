import type { Dashboard, Status } from './api.js';

type Filters = {filter:Status|'all';deferred:boolean;unpaid:boolean};
type Choice = {status:Filters['filter']} | {deferred:boolean} | {unpaid:boolean};

// The unpaid ledger only contains approved reports. Deferred reviews are submitted.
export function reportFilters(current:Filters, choice:Choice):Filters {
  if ('status' in choice) {
    return {filter:choice.status,deferred:false,unpaid:current.unpaid && choice.status==='approved'};
  }
  if ('unpaid' in choice) {
    return {filter:choice.unpaid?'approved':'all',deferred:false,unpaid:choice.unpaid};
  }
  return {filter:'submitted',deferred:choice.deferred,unpaid:false};
}

export function reviewQueues(data:Pick<Dashboard,'reviewCount'|'deferredCount'>) {
  const later=Math.min(data.reviewCount,Math.max(0,data.deferredCount??0));
  return {ready:data.reviewCount-later,later};
}

const plurals = new Intl.PluralRules('ru');
export function reportCount(n:number) {
  const form=plurals.select(n);
  return n+' '+(form==='one'?'отчёт':form==='few'?'отчёта':'отчётов');
}
