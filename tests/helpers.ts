import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import sharp from 'sharp';
import { createApp } from '../server/app.js';
import { migrate } from '../server/domain.js';
import { Problem } from '../server/auth.js';

export const owner = 10101;
export const deputy = 20202;
export const other = 30303;
const testKey = randomUUID();
export function signed(id: number, at = Math.floor(Date.now()/1000), firstName = 'Алексей') {
  const values = { auth_date: String(at), query_id: 'signed-test', user: JSON.stringify({id, first_name:firstName}) };
  const secret = createHmac('sha256','WebAppData').update(testKey).digest();
  const hash = createHmac('sha256',secret).update(Object.entries(values).map(([k,v])=>k+'='+v).join('\n')).digest('hex');
  return new URLSearchParams({...values,hash}).toString();
}
async function freePort() {
  const socket = createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((done,reject)=>socket.close(error=>error?reject(error):done()));
  return port;
}

export async function setup() {
  const port = Number(process.env.BC_TEST_PG_PORT ?? await freePort());
  const password = randomUUID();
  const db = process.env.TEST_DATABASE_URL ? null : new EmbeddedPostgres({
    databaseDir: await mkdtemp(join(tmpdir(),'black-construction-db-')), port, user:'test_runner',password,
    persistent:false, autoRehydrateSymlinks:true, onLog:()=>{}, onError:error=>console.error(error),
    initdbFlags:['--locale=C','--encoding=UTF8'],
  });
  const pool = db ? new pg.Pool({host:'127.0.0.1',port,user:'test_runner',password,database:'postgres'}) : new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});
  try {
    if (db) { await db.initialise(); await db.start(); }
    await migrate(pool);
  } catch (error) {
    await pool.end();
    if (db) await db.stop().catch(()=>{});
    throw error;
  }
  const telegramFiles = new Map<string,Buffer>();
  const server = createApp(pool,{BOT_TOKEN:testKey,OWNER_ID:String(owner)},{
    async upload(_chat,_stage,image) {
      const fileId = 'telegram-photo-'+randomUUID();
      telegramFiles.set(fileId,image.bytes);
      return fileId;
    },
    async download(fileId) {
      const bytes = telegramFiles.get(fileId);
      if (!bytes) throw new Problem(404, 'Скриншот не найден.');
      return bytes;
    },
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  async function call(path: string, id = owner, method = 'GET', body?: object, init?: string) {
    return fetch(url+'/api'+path,{ method, headers: {
      Authorization:'tma '+(init??signed(id)), ...(body && !(body instanceof FormData)?{'Content-Type':'application/json'}:{}),
    }, body: body instanceof FormData?body:body?JSON.stringify(body):undefined });
  }
  async function close() {
    await new Promise<void>(resolve => server.close(()=>resolve()));
    await pool.end();
    await db?.stop();
  }
  return {url,pool,call,close};
}
export function image(color: string) {
  return sharp({create:{width:24,height:24,channels:3,background:color}}).png().toBuffer();
}
export async function form(values: Record<string,string>, files: Record<string,string> = {}) {
  const body = new FormData();
  for (const [k,v] of Object.entries(values)) body.set(k,v);
  for (const [k,v] of Object.entries(files)) body.set(k,new Blob([new Uint8Array(await image(v))],{type:'image/png'}),k+'.png');
  return body;
}
