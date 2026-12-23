import { z } from 'zod';
import { uuid } from '../core/shared.js';

export function channelList<T extends z.ZodType>(target: T) {
  return z
    .array(
      z.strictObject({
        id: uuid,
        label: z.string().trim().min(1).max(80),
        note: z.string().trim().max(280).default(''),
        target: target.optional(),
        email: z.email().max(254).optional(),
        qrId: uuid.optional(),
        qrAlt: z.string().trim().max(160).default(''),
        footer: z.boolean().default(false),
      }),
    )
    .max(12)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, '渠道不可重复')
    .default([]);
}

export const collectionIds = z
  .array(uuid)
  .max(40)
  .refine((ids) => new Set(ids).size === ids.length, '合集条目不可重复')
  .default([]);

export const channelIds = z
  .array(uuid)
  .max(12)
  .refine((ids) => new Set(ids).size === ids.length, '渠道不可重复')
  .default([]);
