import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

const rateFields=z.object({
  revenue:z.number().int().min(0).max(999999999),
  rent:z.number().int().min(0).max(999999999),
  premium:z.number().int().min(1).max(999999999),
});
export const tariffSchema=z.object({high:rateFields,medium:rateFields});
export const rates={
  high:{label:'Высокая',revenue:1_000_000,rent:150_000,premium:450_000},
  medium:{label:'Средняя',revenue:500_000,rent:100_000,premium:250_000},
} as const;
export type Kind=keyof typeof rates;

export async function effectiveRates(db:Pool|PoolClient,date?:Date) {
  const entry=(await db.query(`SELECT rates FROM rate_periods CROSS JOIN company
    WHERE starts_on<=(coalesce($1::timestamptz,now()) AT TIME ZONE timezone)::date
    ORDER BY starts_on DESC LIMIT 1`,[date])).rows[0];
  const custom=entry?.rates;
  return {high:{...rates.high,...custom?.high},medium:{...rates.medium,...custom?.medium}} as Record<Kind,
    {label:string;revenue:number;rent:number;premium:number}>;
}
