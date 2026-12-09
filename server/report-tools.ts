import sharp from 'sharp';
import type { Pool, PoolClient } from 'pg';

export async function perceptualHash(bytes:Buffer) {
  const full=sharp(bytes,{limitInputPixels:30_000_000}).rotate().flatten().greyscale();
  const [horizontal,vertical,centre]=await Promise.all([
    full.clone().resize(9,8,{fit:'fill'}).toColourspace('b-w').raw().toBuffer(),
    full.clone().resize(8,9,{fit:'fill'}).toColourspace('b-w').raw().toBuffer(),
    full.clone().resize(9,8,{fit:'cover'}).toColourspace('b-w').raw().toBuffer(),
  ]);
  let hash='';
  for(const [pixels,width,step] of [[horizontal,9,1],[vertical,8,8],[centre,9,1]] as const) {
    for(let y=0;y<8;y++) for(let x=0;x<8;x++) {
      const index=y*width+x;
      hash+=pixels[index]>pixels[index+step]?'1':'0';
    }
  }
  return hash;
}

export async function saveReportRevision(db:PoolClient,id:string) {
  await db.query(`INSERT INTO report_revisions(report_id,version,fields,evidence)
    SELECT r.id,r.version,jsonb_build_object('kind',r.kind,'account',r.account,'cooldown',r.cooldown,
      'comment',r.comment,'balanceAfter',r.balance_after),
      (SELECT coalesce(jsonb_object_agg(stage,sha256),'{}') FROM evidence WHERE report_id=r.id)
    FROM reports r WHERE r.id=$1 ON CONFLICT DO NOTHING`,[id]);
}

export async function reportHistory(db:Pool,id:string,showSimilar:boolean) {
  const [versions,notes,similar,decisions]=await Promise.all([
    db.query('SELECT version,fields,evidence,created_at FROM report_revisions WHERE report_id=$1 ORDER BY version',[id]),
    db.query('SELECT version,stage,note FROM report_photo_notes WHERE report_id=$1 ORDER BY version DESC,stage',[id]),
    showSimilar ? db.query(`WITH recent AS (
      SELECT e.report_id,e.stage,e.visual_hash FROM evidence e JOIN reports r ON r.id=e.report_id
      WHERE e.report_id<>$1 AND e.visual_hash IS NOT NULL ORDER BY r.started_at DESC LIMIT 3000
    )
    SELECT e.stage,b.report_id,b.stage AS other_stage,bit_count(e.visual_hash # b.visual_hash)::int AS distance
    FROM evidence e CROSS JOIN recent b
    WHERE e.report_id=$1 AND e.visual_hash IS NOT NULL
      AND bit_count(e.visual_hash) BETWEEN 8 AND 184 AND bit_count(b.visual_hash) BETWEEN 8 AND 184
      AND bit_count(e.visual_hash # b.visual_hash)<=18
    ORDER BY distance LIMIT 12`,[id]) : Promise.resolve({rows:[]}),
    db.query(`SELECT a.id,a.action,a.created_at,a.detail->>'note' AS note,a.detail->>'version' AS version,
      CASE WHEN a.detail->>'reviewerRole'='owner' THEN 'Владелец' ELSE coalesce(d.nickname,'Владелец') END AS reviewer
      FROM audit a LEFT JOIN deputies d ON d.telegram_id=a.actor
      WHERE a.detail ? 'report' AND a.detail->>'report'=$1
        AND a.action IN ('Отчёт одобрен','Отчёт отклонён','Отчёт на доработке','Одобрение отменено','Отчёт отложен')
      ORDER BY a.id DESC LIMIT 50`,[id]),
  ]);
  const revisions=versions.rows.map((row,index)=>{
    const prior=versions.rows[index-1];
    return {version:row.version,created_at:row.created_at,fields:row.fields,
      changed:prior?Object.keys(row.fields).filter(key=>row.fields[key]!==prior.fields[key]):[],
      photos:prior?['start','end'].filter(stage=>row.evidence[stage]!==prior.evidence[stage]):[]};
  });
  return {revisions,notes:notes.rows,similar:similar.rows,decisions:decisions.rows};
}
