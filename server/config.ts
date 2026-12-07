import { z } from 'zod';

export const telegramGroupInvite = z.string().regex(/^https:\/\/t\.me\/(?:\+[\w-]{4,128}|joinchat\/[\w-]{4,128}|[a-zA-Z][\w]{4,31})\/?$/);

const config = z.object({
  BOT_TOKEN: z.string().regex(/^\d+:[\w-]+$/),
  OWNER_ID: z.string().regex(/^[1-9]\d{0,15}$/),
  DATABASE_URL: z.string().min(1),
  PUBLIC_URL: z.url({ protocol: /^https$/ }),
  GROUP_INVITE_URL: telegramGroupInvite.optional(),
  TELEGRAM_WEBHOOK: z.boolean(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});
export type Config = z.infer<typeof config>;
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = config.safeParse({
    ...env, PUBLIC_URL: env.PUBLIC_URL || env.RENDER_EXTERNAL_URL,
    DATABASE_URL: env.DATABASE_URL_UNPOOLED || env.DATABASE_URL,
    GROUP_INVITE_URL: env.GROUP_INVITE_URL?.trim() || undefined,
    TELEGRAM_WEBHOOK: Boolean(env.RENDER_EXTERNAL_URL),
  });
  if (!result.success) {
    throw new Error('Проверьте переменные: ' + result.error.issues.map(issue => issue.path.join('.')).join(', '));
  }
  return result.data;
}
