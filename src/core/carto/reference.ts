import { z } from 'zod';
export const isTiff = (s: string): boolean => /\.tiff?$/i.test(s);
// The north-west pixel edge, not the position of the TIFF tie point (often the centre).
export const cartoFrameSchema = z.strictObject({
  epsg: z
    .number()
    .int()
    .refine((n) => (n >= 32601 && n <= 32660) || (n >= 32701 && n <= 32760), '需要 WGS84 UTM 分区'),
  left: z.number(),
  top: z.number(),
});
export type CartoFrame = z.infer<typeof cartoFrameSchema>;
