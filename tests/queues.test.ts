import test from 'node:test';
import assert from 'node:assert/strict';
import { reportCount, reportFilters, reviewQueues } from '../web/queues.js';

test('Число готовых отчётов исключает отложенные и совместимо с прежним API',()=>{
  assert.deepEqual(reviewQueues({reviewCount:5,deferredCount:2}),{ready:3,later:2});
  assert.deepEqual(reviewQueues({reviewCount:2,deferredCount:2}),{ready:0,later:2});
  assert.deepEqual(reviewQueues({reviewCount:2}),{ready:2,later:0});
});

test('Фильтры оплаты и отложенной проверки не пересекаются',()=>{
  const ready={filter:'submitted',deferred:false,unpaid:false} as const;
  const later=reportFilters(ready,{deferred:true});
  const owed=reportFilters(later,{unpaid:true});
  assert.deepEqual(owed,{filter:'approved',deferred:false,unpaid:true});
  assert.deepEqual(reportFilters(owed,{status:'submitted'}),ready);
  assert.deepEqual(reportFilters(owed,{deferred:true}),later);
  assert.deepEqual(reportFilters(later,{deferred:false}),ready);
  assert.deepEqual(reportFilters(owed,{unpaid:false}),{filter:'all',deferred:false,unpaid:false});
});

test('Склонения в очереди',()=>{
  assert.deepEqual([0,1,2,11,21,24].map(reportCount),['0 отчётов','1 отчёт','2 отчёта','11 отчётов','21 отчёт','24 отчёта']);
});
