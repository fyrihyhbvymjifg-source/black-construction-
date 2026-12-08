import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { Problem } from './auth.js';
import { type SubmittedPhoto, type TelegramPhoto } from './domain.js';
import { perceptualHash } from './report-tools.js';

type TelegramFile = {file_id:string;file_unique_id:string;file_size?:number};
export type TelegramAttachments = {
  photo?:TelegramFile[];
  document?:TelegramFile & {file_name?:string;mime_type?:string};
};
export type DownloadScreenshot = (fileId:string)=>Promise<Buffer>;

export function reportAttachment(message:TelegramAttachments|undefined):TelegramPhoto|undefined {
  const photo=message?.photo?.at(-1);
  if(photo) return {fileId:photo.file_id,uniqueId:photo.file_unique_id};
  const file=message?.document;
  if(file&&(file.mime_type==='image/jpeg'||/\.jpe?g$/i.test(file.file_name??''))) {
    return {fileId:file.file_id,uniqueId:file.file_unique_id,document:true,fileSize:file.file_size};
  }
}

export async function prepareReportPhoto(photo:TelegramPhoto,download?:DownloadScreenshot):Promise<SubmittedPhoto> {
  if(!photo.document) return photo;
  const maxBytes=8*1024*1024;
  if((photo.fileSize??0)>maxBytes) throw new Problem(400,'JPG-файл должен быть не больше 8 МБ.');
  if(!download) throw new Problem(503,'JPG-файл пока недоступен. Попробуйте отправить его ещё раз.');
  const original=await download(photo.fileId);
  if(original.length>maxBytes) throw new Problem(400,'JPG-файл должен быть не больше 8 МБ.');
  let bytes:Buffer;
  try {
    const source=sharp(original,{limitInputPixels:30_000_000});
    if((await source.metadata()).format!=='jpeg') throw new Error('Expected JPEG');
    bytes=await source.rotate().resize({width:2400,height:2400,fit:'inside',withoutEnlargement:true})
      .jpeg({quality:90}).toBuffer();
  } catch {
    throw new Problem(400,'Не удалось прочитать JPG-файл. Пришлите другой скриншот.');
  }
  return {uniqueId:photo.uniqueId,bytes,uploadHash:createHash('sha256').update(bytes).digest('hex'),
    visualHash:await perceptualHash(bytes)};
}
